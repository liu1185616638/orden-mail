use keyring::Entry;

use crate::error::{AppError, AppResult};

const SERVICE_NAME: &str = "com.ordenmail.desktop";

/// 将账号的授权码/密码安全写入 Windows 凭据管理器（绝不落盘至 SQLite）
pub fn save_secret(account_id: &str, secret: &str) -> AppResult<()> {
    let entry = Entry::new(SERVICE_NAME, account_id)
        .map_err(|e| AppError::Keyring(e.to_string()))?;
    entry
        .set_password(secret)
        .map_err(|e| AppError::Keyring(e.to_string()))
}

/// 从 Windows 凭据管理器读取账号授权码/密码
pub fn load_secret(account_id: &str) -> AppResult<String> {
    let entry = Entry::new(SERVICE_NAME, account_id)
        .map_err(|e| AppError::Keyring(e.to_string()))?;
    entry
        .get_password()
        .map_err(|e| AppError::Keyring(format!("未找到账号凭据（请重新配置授权码）：{e}")))
}

/// 删除账号时同步清理系统凭据
pub fn delete_secret(account_id: &str) -> AppResult<()> {
    let entry = Entry::new(SERVICE_NAME, account_id)
        .map_err(|e| AppError::Keyring(e.to_string()))?;
    // 若系统里本就不存在该凭据，忽略报错保持删除幂等
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(AppError::Keyring(e.to_string())),
    }
}
