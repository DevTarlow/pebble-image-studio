use serde::Serialize;

/// Error payload returned by Tauri commands when an operation itself fails.
/// Expected capability limits (such as unsupported hardware) are returned in
/// the command's success payload instead.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

impl CommandError {
    pub fn new(code: impl Into<String>, message: impl Into<String>, hint: Option<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            hint,
        }
    }

    pub fn probe_failed() -> Self {
        Self::new(
            "probeFailed",
            "The hardware check did not finish.",
            Some(
                "Try again. If this keeps happening, restart Pebble Image Studio and check that \
                 your NVIDIA driver is installed."
                    .to_string(),
            ),
        )
    }

    pub fn workspace_task_failed() -> Self {
        Self::new(
            "operationFailed",
            "The operation did not finish.",
            Some("Try again. If this keeps happening, restart Pebble Image Studio.".to_string()),
        )
    }
}
