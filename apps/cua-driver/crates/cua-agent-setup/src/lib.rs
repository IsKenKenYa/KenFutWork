// KenFutWork 本地隔离实现：内嵌驱动不需要改写外部编码代理的全局 MCP 配置。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub struct HostEnv {
    pub path: Vec<PathBuf>,
    pub run_agent_clis: bool,
    pub vars: BTreeMap<String, String>,
}

impl HostEnv {
    pub fn isolated(_home: &Path) -> Self {
        Self {
            path: Vec::new(),
            run_agent_clis: false,
            vars: BTreeMap::new(),
        }
    }
}

pub struct McpServer;

impl McpServer {
    pub fn driver(_bin: impl AsRef<Path>) -> Self {
        Self
    }
}

pub struct Outcome {
    pub item: String,
    pub detail: String,
}

impl Outcome {
    pub fn failed(&self) -> bool {
        true
    }
}

pub struct AgentSetup;

impl AgentSetup {
    pub fn new(_env: HostEnv) -> Self {
        Self
    }

    pub fn configure_mcp_only(
        &self,
        _agents: &[String],
        _server: &McpServer,
    ) -> Result<Vec<Outcome>, String> {
        Err("embedded kenfutwork driver does not modify external agent configs".to_owned())
    }
}
