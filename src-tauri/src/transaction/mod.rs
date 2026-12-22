use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

/// Fine-grained scoped concurrency locker.
/// Serializes conflicting mutations touching the same target directory, shared `.agents` directory,
/// skill ID, or MCP config file, while allowing independent scopes to run without a global UI lock.
/// Acquires locks in deterministic sorted key order to guarantee deadlock freedom.
#[derive(Default)]
pub struct ScopeLocker {
    locks: Mutex<HashMap<String, Arc<AsyncMutex<()>>>>,
}

impl ScopeLocker {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn acquire_scopes(&self, mut keys: Vec<String>) -> Vec<OwnedMutexGuard<()>> {
        keys.sort();
        keys.dedup();
        let mutexes: Vec<Arc<AsyncMutex<()>>> = {
            let mut map = self.locks.lock().unwrap();
            keys.into_iter()
                .map(|k| {
                    map.entry(k)
                        .or_insert_with(|| Arc::new(AsyncMutex::new(())))
                        .clone()
                })
                .collect()
        };
        let mut guards = Vec::with_capacity(mutexes.len());
        for m in mutexes {
            guards.push(m.lock_owned().await);
        }
        guards
    }
}
