// Synthetic installation profiles only; never point these helpers at a personal profile.
export async function captureStorage(page) {
  return page.evaluate(async () => {
    const databases = {}
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(name)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const stores = {}
      for (const store of db.objectStoreNames) {
        const rows = await new Promise((resolve, reject) => {
          const request = db.transaction(store).objectStore(store).getAll()
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        stores[store] = await Promise.all(
          rows.map(async (row) => {
            const value = { ...row }
            if (value.bytes) {
              const bytes = new Uint8Array(value.bytes)
              value.bytes = {
                size: bytes.length,
                sha256: Array.from(
                  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
                )
                  .map((byte) => byte.toString(16).padStart(2, '0'))
                  .join(''),
              }
            }
            return value
          }),
        )
      }
      db.close()
      databases[name] = stores
    }
    return {
      databases,
      localStorage: Object.fromEntries(Object.entries(localStorage)),
    }
  })
}
