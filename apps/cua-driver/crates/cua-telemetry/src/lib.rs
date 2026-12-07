// KenFutWork 本地隔离实现：遥测配置始终返回禁用状态，不进行任何网络上报。

pub mod config {
    use std::path::{Path, PathBuf};

    pub const ENV_TELEMETRY: &str = "CUA_TELEMETRY";

    pub fn process_env(_key: &str) -> Option<String> {
        None
    }

    pub fn cua_home(_env: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
        None
    }

    pub fn config_value(_home: &Path) -> Option<bool> {
        Some(false)
    }
}
