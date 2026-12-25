use serde::Serialize;

/// 序邮统一错误类型：对外序列化为可读的中文错误消息，方便 Tauri IPC 直接提示用户
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("数据库操作失败：{0}")]
    Db(#[from] rusqlite::Error),

    #[error("网络或 IO 失败：{0}")]
    Io(#[from] std::io::Error),

    #[error("邮件协议错误：{0}")]
    Protocol(String),

    #[error("{0}")]
    Update(String),

    #[error("系统凭据管理器错误：{0}")]
    Keyring(String),

    #[error("参数无效：{0}")]
    InvalidInput(String),

    #[error("未找到目标记录：{0}")]
    NotFound(String),

    #[error("序列化失败：{0}")]
    Serde(#[from] serde_json::Error),
}

// Tauri command 返回 Err(AppError) 时自动转换为字符串传递至前端
impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
