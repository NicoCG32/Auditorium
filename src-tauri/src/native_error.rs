use serde::Serialize;
use std::{fmt, io};

pub type NativeResult<T> = Result<T, NativeError>;

#[derive(Debug, Clone, Serialize)]
pub struct NativeError {
    pub code: &'static str,
    pub message: String,
}

impl NativeError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn cancelled() -> Self {
        Self::new("cancelled", "Operación cancelada.")
    }
}

impl fmt::Display for NativeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.message.fmt(formatter)
    }
}

impl std::error::Error for NativeError {}

impl From<io::Error> for NativeError {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::NotFound => Self::new(
                "missing",
                "No encontramos el archivo. Puede haberse movido o estar en una unidad desconectada.",
            ),
            io::ErrorKind::PermissionDenied => Self::new(
                "permission",
                "Windows no permite acceder a esa ubicación. Elige otra carpeta o revisa sus permisos.",
            ),
            io::ErrorKind::StorageFull => Self::new(
                "space",
                "No hay espacio para completar la operación. Libera espacio o elige otra unidad.",
            ),
            _ => Self::new(
                "io",
                "No pudimos completar la lectura o el guardado. Comprueba el archivo y vuelve a intentarlo.",
            ),
        }
    }
}

impl From<serde_json::Error> for NativeError {
    fn from(_: serde_json::Error) -> Self {
        Self::new(
            "invalid",
            "El archivo no tiene el formato esperado. Los datos guardados se conservan.",
        )
    }
}

impl From<zip::result::ZipError> for NativeError {
    fn from(error: zip::result::ZipError) -> Self {
        match error {
            zip::result::ZipError::Io(error) => Self::from(error),
            _ => Self::new(
                "archive",
                "No pudimos verificar este respaldo. Comprueba que el archivo esté completo.",
            ),
        }
    }
}
