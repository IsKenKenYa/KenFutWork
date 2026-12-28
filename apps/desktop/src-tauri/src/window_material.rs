//! 原生窗口材质（macOS 26+ NSGlassEffectView 液态玻璃 / macOS 12–15 Sidebar Vibrancy）。
//!
//! 直接复用 Tauri 2.12.5 内置 `window.set_effects`，零额外 crate 与私有 API：
//! - `"liquid"`：macOS 26+ 启用 `Effect::LiquidGlassRegular`，旧版 macOS 自动降级 `Effect::Sidebar`；
//! - `"frosted"`：macOS 启用 `Effect::Sidebar`；
//! - `"solid"`：清除原生窗口材质，恢复不透明底色；
//! - 非 macOS 平台显式返回 `"unsupported"`，由前端保持不透明底色与纯 CSS/WebGL2 材质。

use tauri::Webview;
#[cfg(target_os = "macos")]
use tauri::window::{Effect, EffectState, EffectsBuilder};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WindowMaterial {
    Liquid,
    Frosted,
    Solid,
}

impl WindowMaterial {
    pub(crate) fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "liquid" => Ok(Self::Liquid),
            "frosted" => Ok(Self::Frosted),
            "solid" => Ok(Self::Solid),
            other => Err(format!("不支持的窗口材质：{other}")),
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Liquid => "liquid",
            Self::Frosted => "frosted",
            Self::Solid => "solid",
        }
    }
}

#[tauri::command]
pub fn set_window_material(webview: Webview, material: String) -> Result<String, String> {
    // 必须使用 Webview（而非 WebviewWindow）：右栏嵌入浏览器挂载子 webview 后，
    // `window.is_webview_window()` 为 false，WebviewWindow 参数提取会直接报错。
    let window = webview.window();
    if webview.label() != "main" || window.label() != "main" {
        return Err("仅主窗口支持切换原生材质。".into());
    }
    let parsed = WindowMaterial::parse(&material)?;
    if parsed == WindowMaterial::Solid {
        #[cfg(target_os = "macos")]
        {
            window
                .set_effects(None)
                .map_err(|error| format!("清除 macOS 原生材质失败：{error}"))?;
            return Ok(parsed.as_str().to_string());
        }
        #[cfg(not(target_os = "macos"))]
        {
            return Ok("unsupported".to_string());
        }
    }

    #[cfg(target_os = "macos")]
    {
        let effects = match parsed {
            WindowMaterial::Liquid => EffectsBuilder::new()
                .effects([Effect::LiquidGlassRegular, Effect::Sidebar])
                .state(EffectState::FollowsWindowActiveState)
                .build(),
            WindowMaterial::Frosted => EffectsBuilder::new()
                .effects([Effect::Sidebar])
                .state(EffectState::FollowsWindowActiveState)
                .build(),
            WindowMaterial::Solid => unreachable!(),
        };
        window
            .set_effects(Some(effects))
            .map_err(|error| format!("设置 macOS 原生材质失败：{error}"))?;
        return Ok(parsed.as_str().to_string());
    }

    #[cfg(not(target_os = "macos"))]
    {
        Ok("unsupported".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::WindowMaterial;

    #[test]
    fn parses_closed_window_material_variants() {
        assert_eq!(WindowMaterial::parse("liquid").unwrap(), WindowMaterial::Liquid);
        assert_eq!(WindowMaterial::parse(" frosted ").unwrap(), WindowMaterial::Frosted);
        assert_eq!(WindowMaterial::parse("solid").unwrap(), WindowMaterial::Solid);
        assert!(WindowMaterial::parse("acrylic").is_err());
        assert!(WindowMaterial::parse("").is_err());
    }
}
