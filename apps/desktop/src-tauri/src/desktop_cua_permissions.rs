use std::path::{Path, PathBuf};

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CuaPermissionKind {
    Accessibility,
    ScreenRecording,
    Automation,
}

fn cua_settings_url(permission: CuaPermissionKind) -> &'static str {
    match permission {
        CuaPermissionKind::Accessibility => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        }
        CuaPermissionKind::ScreenRecording => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        }
        CuaPermissionKind::Automation => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CuaPermissionOwner {
    app_path: String,
    display_name: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CuaDesktopPermissionStatus {
    in_app_bundle: bool,
    app_path: String,
    display_name: String,
    bundle_id: String,
    accessibility: bool,
    screen_recording: bool,
    reason: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CuaScreenCaptureProbeResult {
    screen_recording: bool,
    capturable: bool,
    message: String,
}

fn find_app_bundle(executable: &Path) -> Option<PathBuf> {
    executable
        .ancestors()
        .find(|path| path.extension().is_some_and(|ext| ext == "app"))
        .map(Path::to_path_buf)
}

/// 路径来自当前运行的应用，页面不能指定另一授权主体。
#[tauri::command]
pub fn cua_permission_owner(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<CuaPermissionOwner, String> {
    crate::data_location::snapshot(&app, &window)?;
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let bundle = find_app_bundle(&executable).ok_or("请通过 KenFutWork.app 启动桌面应用。")?;
    Ok(CuaPermissionOwner {
        app_path: bundle.to_string_lossy().to_string(),
        display_name: app
            .config()
            .product_name
            .clone()
            .unwrap_or_else(|| "KenFutWork".into()),
    })
}

/// 读取当前宿主进程实时 TCC 权限，不触发系统弹窗。
#[tauri::command]
pub fn cua_permission_status(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<CuaDesktopPermissionStatus, String> {
    crate::data_location::snapshot(&app, &window)?;
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let bundle = find_app_bundle(&executable);
    let display_name = app
        .config()
        .product_name
        .clone()
        .unwrap_or_else(|| "KenFutWork".into());
    let bundle_id = app.config().identifier.clone();
    let app_path = bundle
        .as_ref()
        .unwrap_or(&executable)
        .to_string_lossy()
        .to_string();
    if bundle.is_none() && cfg!(target_os = "macos") {
        return Ok(CuaDesktopPermissionStatus {
            in_app_bundle: false,
            app_path,
            display_name,
            bundle_id,
            accessibility: false,
            screen_recording: false,
            reason: Some("请通过 KenFutWork.app 启动桌面应用以授予系统权限。".into()),
        });
    }
    #[cfg(target_os = "macos")]
    let (accessibility, screen_recording) =
        unsafe { (AXIsProcessTrusted(), CGPreflightScreenCaptureAccess()) };
    #[cfg(not(target_os = "macos"))]
    let (accessibility, screen_recording) = (true, true);
    Ok(CuaDesktopPermissionStatus {
        in_app_bundle: true,
        app_path,
        display_name,
        bundle_id,
        accessibility,
        screen_recording,
        reason: None,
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
        let status = std::process::Command::new("open")
            .arg(cua_settings_url(permission))
            .status()
            .map_err(|error| format!("打开系统设置失败：{error}"))?;
        if !status.success() {
            return Err("系统设置未能打开，请手动进入隐私与安全性。".into());
        }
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
#[repr(C)]
struct CgPoint {
    x: f64,
    y: f64,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct CgSize {
    width: f64,
    height: f64,
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct CgRect {
    origin: CgPoint,
    size: CgSize,
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    /// 仅查询，不弹窗。
    fn CGPreflightScreenCaptureAccess() -> bool;
    /// 触发系统原生授权框；用户点过「允许」后本次返回 true。
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGMainDisplayID() -> u32;
    fn CGDisplayCreateImageForRect(display: u32, rect: CgRect) -> *const std::ffi::c_void;
    fn CGImageRelease(image: *const std::ffi::c_void);
}

/// 在已授「屏幕录制」后尝试 1x1 像素实采，用于触发或确认 macOS 15+ 直接抓屏授权。
#[tauri::command]
pub fn probe_cua_screen_capture(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<CuaScreenCaptureProbeResult, String> {
    cua_permission_owner(app, window)?;
    #[cfg(target_os = "macos")]
    unsafe {
        if !CGPreflightScreenCaptureAccess() {
            return Ok(CuaScreenCaptureProbeResult {
                screen_recording: false,
                capturable: false,
                message: "系统设置中尚未授予屏幕录制权限。".into(),
            });
        }
        let image = CGDisplayCreateImageForRect(
            CGMainDisplayID(),
            CgRect {
                origin: CgPoint { x: 0.0, y: 0.0 },
                size: CgSize {
                    width: 1.0,
                    height: 1.0,
                },
            },
        );
        if image.is_null() {
            return Ok(CuaScreenCaptureProbeResult {
                screen_recording: true,
                capturable: false,
                message: "系统已开启屏幕录制开关，但实采未能取得画面，请在系统弹框允许或重启应用后重试。".into(),
            });
        }
        CGImageRelease(image);
        return Ok(CuaScreenCaptureProbeResult {
            screen_recording: true,
            capturable: true,
            message: "屏幕录制与实采权限验证通过。".into(),
        });
    }
    #[cfg(not(target_os = "macos"))]
    Ok(CuaScreenCaptureProbeResult {
        screen_recording: true,
        capturable: true,
        message: "当前平台无需 macOS 屏幕录制验证。".into(),
    })
}

/// 先请求系统原生授权框，让系统把当前应用放进「屏幕录制」列表。
///
/// 已授权直接返回 true；用户拒绝或系统不再弹框时返回 false，调用方继续打开设置面板。
#[tauri::command]
pub fn request_cua_screen_recording_access(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<bool, String> {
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
    fn find_app_bundle_extracts_macos_bundle_ancestor() {
        assert_eq!(
            find_app_bundle(Path::new(
                "/Applications/KenFutWork.app/Contents/MacOS/kenfutwork-desktop"
            )),
            Some(PathBuf::from("/Applications/KenFutWork.app"))
        );
        assert_eq!(
            find_app_bundle(Path::new("/usr/local/bin/kenfutwork-desktop")),
            None
        );
    }
}
