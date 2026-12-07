//! 桌面壳的**系统缝**：下载落盘（`save_file`）、文件管理器定位（`reveal_path`）、
//! 外链交给系统浏览器（`open_external`）。
//!
//! 为什么要有这一层：macOS 壳的内核是 WKWebView——`<a download>` 点了毫无反应，
//! `target="_blank"` 开不了新窗口；同一份 Web 代码在浏览器里都好好的，进壳就「没反应」。
//! 约定：前端拿好字节（blob/dataURL 都行）→ `save_file` 落系统下载目录 → `reveal_path`
//! 定位过去（即用户口径的「打开访达窗口」，也是下载成功的唯一可见反馈）；外链统一
//! `open_external` 交给系统默认浏览器。
//!
//! 安全口径：落点**固定**系统下载目录（不接受前端传目标路径）；文件名只留末段并清洗
//! 分隔符/控制字符；外链只接受 http/https——防页面被劫持时借壳写任意位置或唤起协议处理器。

use std::path::{Path, PathBuf};

use base64::Engine as _;
use tauri::Manager;

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CuaPermissionKind {
    Accessibility,
    ScreenRecording,
    Automation,
}

fn cua_settings_url(permission: CuaPermissionKind) -> &'static str {
    match permission {
        CuaPermissionKind::Accessibility => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        CuaPermissionKind::ScreenRecording => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        CuaPermissionKind::Automation => "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CuaPermissionOwner {
    app_path: String,
    display_name: String,
}

/// 路径来自当前运行的应用，页面不能指定另一授权主体。
#[tauri::command]
pub fn cua_permission_owner(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<CuaPermissionOwner, String> {
    crate::data_location::snapshot(&app, &window)?;
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let bundle = executable.ancestors().find(|path| path.extension().is_some_and(|ext| ext == "app"))
        .ok_or("请通过 KenFutWork.app 启动桌面应用。")?;
    Ok(CuaPermissionOwner {
        app_path: bundle.to_string_lossy().to_string(),
        display_name: app.config().product_name.clone().unwrap_or_else(|| "KenFutWork".into()),
    })
}

/// 只打开对应系统设置；权限必须由用户手动批准。
#[tauri::command]
pub fn open_cua_permission_settings(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    permission: CuaPermissionKind,
) -> Result<(), String> {
    cua_permission_owner(app, window)?;
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open").arg(cua_settings_url(permission)).status()
            .map_err(|error| format!("打开系统设置失败：{error}"))?;
        if !status.success() { return Err("系统设置未能打开，请手动进入隐私与安全性。".into()); }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = permission;
        Err("该权限入口仅适用于 macOS。".into())
    }
}

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXIsProcessTrustedWithOptions(options: *const std::ffi::c_void) -> bool;
    static kAXTrustedCheckOptionPrompt: *const std::ffi::c_void;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFBooleanTrue: *const std::ffi::c_void;
    static kCFTypeDictionaryKeyCallBacks: std::ffi::c_void;
    static kCFTypeDictionaryValueCallBacks: std::ffi::c_void;
    fn CFDictionaryCreate(
        allocator: *const std::ffi::c_void,
        keys: *const *const std::ffi::c_void,
        values: *const *const std::ffi::c_void,
        num_values: isize,
        key_callbacks: *const std::ffi::c_void,
        value_callbacks: *const std::ffi::c_void,
    ) -> *const std::ffi::c_void;
    fn CFRelease(cf: *const std::ffi::c_void);
}

/// 触发 macOS 原生「辅助功能」授权提示框，使系统把主应用放入辅助功能列表。
#[tauri::command]
pub fn request_cua_accessibility_access(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<bool, String> {
    cua_permission_owner(app, window)?;
    #[cfg(target_os = "macos")]
    {
        unsafe {
            if AXIsProcessTrusted() {
                return Ok(true);
            }
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            let options = CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks as *const _ as *const std::ffi::c_void,
                &kCFTypeDictionaryValueCallBacks as *const _ as *const std::ffi::c_void,
            );
            let trusted = AXIsProcessTrustedWithOptions(options);
            if !options.is_null() {
                CFRelease(options);
            }
            return Ok(trusted);
        }
    }
    #[cfg(not(target_os = "macos"))]
    Ok(false)
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    /// 仅查询，不弹窗。
    fn CGPreflightScreenCaptureAccess() -> bool;
    /// 触发系统原生授权框；用户点过「允许」后本次返回 true。
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// 先请求系统原生授权框，让系统把当前应用放进「屏幕录制」列表。
///
/// 已授权直接返回 true；用户拒绝或系统不再弹框时返回 false，调用方继续打开设置面板。
#[tauri::command]
pub fn request_cua_screen_recording_access(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<bool, String> {
    // 与打开设置一致：只允许从应用包内调用，页面不能指定别的授权主体。
    cua_permission_owner(app, window)?;
    #[cfg(target_os = "macos")]
    {
        unsafe {
            if CGPreflightScreenCaptureAccess() {
                return Ok(true);
            }
            return Ok(CGRequestScreenCaptureAccess());
        }
    }
    #[cfg(not(target_os = "macos"))]
    Ok(false)
}

/// 清洗前端传来的文件名：先按路径分隔符取**末段**（防 `../` 穿越），再剥控制字符；
/// 空名/纯点号兜底；超长截断（下载目录的文件名没必要超 120 字符）。
pub fn sanitize_filename(raw: &str) -> String {
    let last_segment = raw.rsplit(['/', '\\', ':']).next().unwrap_or(raw);
    let name: String = last_segment.chars().filter(|c| !c.is_control()).collect();
    let name = name.trim().trim_start_matches('.');
    if name.is_empty() {
        return "download".into();
    }
    if name.chars().count() <= 120 {
        return name.to_string();
    }
    name.chars().take(120).collect()
}

/// 重名自动顺延：`a.png` → `a (1).png`（stem 加序号，扩展名保留）——
/// 与 Safari/Chrome 下载同一条用户习惯，不静默覆盖已有文件。
pub fn dedupe_download_path(dir: &Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(name);
    let ext = Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| format!(".{ext}"))
        .unwrap_or_default();
    for index in 1..10_000u32 {
        let indexed = dir.join(format!("{stem} ({index}){ext}"));
        if !indexed.exists() {
            return indexed;
        }
    }
    dir.join(format!("{stem} (many){ext}"))
}

/// 外链白名单：只放 http/https（`file:`、自定义 scheme、`javascript:` 一律不交给系统）。
pub fn validate_external_url(url: &str) -> Result<(), String> {
    if (url.starts_with("http://") || url.starts_with("https://"))
        && !url.chars().any(char::is_control)
        && tauri::Url::parse(url).is_ok_and(|url| url.has_host())
    {
        return Ok(());
    }
    Err("请使用有效的 http 或 https 网页链接".to_string())
}

/// 下载落盘：base64 字节 → 系统下载目录（重名顺延）。返回最终绝对路径（前端拿它定位）。
#[tauri::command]
pub fn save_file(
    app: tauri::AppHandle,
    name: String,
    data_base64: String,
) -> Result<String, String> {
    let dir = app
        .path()
        .download_dir()
        .map_err(|error| format!("无法定位系统下载目录：{error}"))?;
    std::fs::create_dir_all(&dir).map_err(|error| format!("无法创建下载目录：{error}"))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|error| format!("下载数据不是合法的 base64：{error}"))?;
    let path = dedupe_download_path(&dir, &sanitize_filename(&name));
    std::fs::write(&path, bytes)
        .map_err(|error| format!("写入下载文件失败（{}）：{error}", path.display()))?;
    Ok(path.to_string_lossy().to_string())
}

/// 在系统文件管理器里定位文件（macOS Finder / Windows 资源管理器 / Linux 桌面）。
#[tauri::command]
pub fn reveal_path(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err(format!("文件不存在：{path}"));
    }
    #[cfg(target_os = "macos")]
    let (command, args): (&str, Vec<String>) = ("open", vec!["-R".into(), path]);
    #[cfg(target_os = "windows")]
    let (command, args): (&str, Vec<String>) = ("explorer", vec![format!("/select,{path}")]);
    #[cfg(all(unix, not(target_os = "macos")))]
    let (command, args): (&str, Vec<String>) = (
        "xdg-open",
        vec![target
            .parent()
            .map(|parent| parent.to_string_lossy().to_string())
            .unwrap_or(path)],
    );
    std::process::Command::new(command)
        .args(&args)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("打开系统文件管理器失败：{error}"))
}

/// 外链交给系统默认浏览器（WKWebView 里 `target="_blank"` 开不了新窗口）。
#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    validate_external_url(&url)?;
    open_external_url(&url)
}

#[cfg(windows)]
fn open_external_url(url: &str) -> Result<(), String> {
    use std::ptr::null;
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

    let url: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    // URL 已校验且以空字符结束；系统直接按 URL 协议选择浏览器。
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            null(),
            url.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    } as isize;
    if result > 32 {
        Ok(())
    } else {
        Err(format!("打开系统浏览器失败：{result}"))
    }
}

#[cfg(unix)]
fn open_external_url(url: &str) -> Result<(), String> {
    let command = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    std::process::Command::new(command)
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("打开系统浏览器失败：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cua_settings_only_accepts_two_known_permission_panes() {
        assert!(cua_settings_url(CuaPermissionKind::Accessibility).ends_with("Privacy_Accessibility"));
        assert!(cua_settings_url(CuaPermissionKind::ScreenRecording).ends_with("Privacy_ScreenCapture"));
        assert!(serde_json::from_str::<CuaPermissionKind>("\"file:///etc/passwd\"").is_err());
    }

    #[test]
    fn sanitize_filename_strips_paths_and_controls() {
        assert_eq!(sanitize_filename("a/b/c.png"), "c.png");
        assert_eq!(sanitize_filename("..\\evil.exe"), "evil.exe");
        assert_eq!(sanitize_filename("C:\\temp\\x.bin"), "x.bin");
        assert_eq!(sanitize_filename("re\u{7}port.pdf"), "report.pdf");
        assert_eq!(sanitize_filename("  spaced  "), "spaced");
        assert_eq!(sanitize_filename(""), "download");
        assert_eq!(sanitize_filename("..."), "download");
        assert_eq!(sanitize_filename(".hidden"), "hidden");
    }

    #[test]
    fn sanitize_filename_truncates_to_120_chars() {
        let long = "x".repeat(300);
        assert_eq!(sanitize_filename(&long).chars().count(), 120);
    }

    #[test]
    fn dedupe_keeps_unique_name_and_indexes_collisions() {
        let root = std::env::temp_dir().join(format!("kfw-dedupe-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let first = dedupe_download_path(&root, "a.png");
        std::fs::write(&first, b"x").unwrap();
        let second = dedupe_download_path(&root, "a.png");
        std::fs::write(&second, b"y").unwrap();
        assert_eq!(first.file_name().unwrap(), "a.png");
        assert_eq!(second.file_name().unwrap(), "a (1).png");
        let third = dedupe_download_path(&root, "a.png");
        assert_eq!(third.file_name().unwrap(), "a (2).png");
        // 无扩展名同样顺延
        assert_eq!(
            dedupe_download_path(&root, "noext").file_name().unwrap(),
            "noext"
        );
        std::fs::write(root.join("noext"), b"w").unwrap();
        assert_eq!(
            dedupe_download_path(&root, "noext").file_name().unwrap(),
            "noext (1)"
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn external_url_whitelist_only_http_https() {
        assert!(validate_external_url("https://example.com/docs").is_ok());
        assert!(validate_external_url("http://localhost:3000/x").is_ok());
        assert!(validate_external_url("https://example.com/?q=a&next=b#c").is_ok());
        assert!(validate_external_url("https://example.com/\0private").is_err());
        assert!(validate_external_url("https://").is_err());
        assert!(validate_external_url("file:///etc/passwd").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("ms-settings:update").is_err());
    }
}
