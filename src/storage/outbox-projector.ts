import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { WorkspaceSyncReport } from "../domain/index.js";
import { sha256Hex } from "./hash.js";
import type { NovelSqliteStore } from "./sqlite-store.js";

export class OutboxProjector {
  constructor(
    private readonly store: NovelSqliteStore,
    private readonly exportRootDir: string,
  ) {}

  /**
   * Flushes all unmaterialized entries in `export_outbox` via atomic write-temp + fsync + rename.
   */
  flushOutbox(): number {
    const pending = this.store.listPendingOutboxEntries();
    let count = 0;

    for (const entry of pending) {
      const targetPath = join(this.exportRootDir, entry.relativePath);
      const parentDir = dirname(targetPath);
      mkdirSync(parentDir, { recursive: true });

      const tmpPath = `${targetPath}.tmp.${process.pid}.${entry.id}`;
      writeFileSync(tmpPath, entry.content, "utf8");
      const fd = openSync(tmpPath, "r+");
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmpPath, targetPath);

      this.store.markOutboxEntryMaterialized(entry);
      count++;
    }

    return count;
  }

  /**
   * Detects external/human edits on projected Markdown files using `content_hash`.
   * If `importChanges` is true, imports modified chapter/wiki files back into SQLite ACID store.
   */
  reconcileManualEdits(options?: {
    importChanges?: boolean;
  }): WorkspaceSyncReport["modifiedFilesDetected"] {
    const tracked = this.store.listExportedFileHashes();
    const detected: WorkspaceSyncReport["modifiedFilesDetected"] = [];

    for (const item of tracked) {
      if (item.targetType !== "chapter" && item.targetType !== "wiki") {
        continue;
      }
      const fullPath = join(this.exportRootDir, item.relativePath);
      if (!existsSync(fullPath)) continue;

      const diskContent = readFileSync(fullPath, "utf8");
      const actualHash = sha256Hex(diskContent);
      if (actualHash !== item.contentHash) {
        const shouldImport = options?.importChanges === true;
        if (shouldImport) {
          this.store.importManualFileEdit(
            item.targetType,
            item.targetKey,
            diskContent,
            actualHash,
          );
        }
        detected.push({
          targetType: item.targetType,
          targetKey: item.targetKey,
          filePath: fullPath,
          expectedHash: item.contentHash,
          actualHash,
          imported: shouldImport,
        });
      }
    }

    return detected;
  }
}
