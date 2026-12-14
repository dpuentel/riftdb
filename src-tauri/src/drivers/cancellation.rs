use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use crate::error::RiftResult;

pub type AsyncCancelFn =
    Box<dyn FnOnce() -> Pin<Box<dyn Future<Output = RiftResult<()>> + Send>> + Send + 'static>;

#[derive(Default)]
pub struct CancellationRegistry {
    active: Mutex<HashMap<String, AsyncCancelFn>>,
}

impl CancellationRegistry {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn register(
        self: &Arc<Self>,
        query_id: String,
        cancel_fn: AsyncCancelFn,
    ) -> QueryCancellationGuard {
        if let Ok(mut guard) = self.active.lock() {
            guard.insert(query_id.clone(), cancel_fn);
        }
        QueryCancellationGuard {
            query_id,
            registry: Arc::clone(self),
        }
    }

    pub async fn cancel(&self, query_id: &str) -> RiftResult<bool> {
        let maybe_fn = {
            let mut guard = self.active.lock().map_err(|_| {
                crate::error::RiftError::Internal("CancellationRegistry lock poisoned".to_string())
            })?;
            guard.remove(query_id)
        };

        if let Some(cancel_fn) = maybe_fn {
            cancel_fn().await?;
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn unregister(&self, query_id: &str) {
        if let Ok(mut guard) = self.active.lock() {
            guard.remove(query_id);
        }
    }

    pub fn active_count(&self) -> usize {
        self.active.lock().map(|g| g.len()).unwrap_or(0)
    }
}

pub struct QueryCancellationGuard {
    query_id: String,
    registry: Arc<CancellationRegistry>,
}

impl Drop for QueryCancellationGuard {
    fn drop(&mut self) {
        self.registry.unregister(&self.query_id);
    }
}
