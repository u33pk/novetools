import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { EngineEvent, NoveConfig } from "../domain/index.js";
import { NovelSqliteStore } from "../storage/index.js";
import {
  checkConfigReadiness,
  type ConfigReadinessStatus,
  loadOrInitNoveConfig,
} from "./config-loader.js";
import { DefaultNovelEngineHost } from "./engine-host.js";

export interface BookProjectMeta {
  bookId: string;
  title: string;
  genre: string;
  sqlitePath: string;
  exportDir: string;
  createdAt: number;
  lastOpenedAt: number;
}

export interface BookRegistryFile {
  activeBookId: string | null;
  books: BookProjectMeta[];
}

export class BookWorkspaceManager {
  readonly rootDir: string;
  readonly registryPath: string;
  private configPath: string;
  private baseConfig: NoveConfig;
  private registry: BookRegistryFile;
  private activeHost: DefaultNovelEngineHost | null = null;
  private hostUnsubscribe: (() => void) | null = null;
  private readonly listeners = new Set<(event: EngineEvent) => void>();

  constructor(options?: { projectRootDir?: string; configPath?: string }) {
    this.rootDir = resolve(options?.projectRootDir ?? process.cwd());
    const loaded = loadOrInitNoveConfig({
      projectRootDir: this.rootDir,
      configPath: options?.configPath,
    });
    this.configPath = loaded.configPath;
    this.baseConfig = loaded.config;
    this.registryPath = join(this.rootDir, ".nove", "books.json");
    this.registry = this.loadOrInitRegistry();

    if (this.registry.activeBookId) {
      const target = this.registry.books.find(
        (b) => b.bookId === this.registry.activeBookId,
      );
      if (target) {
        this.mountHostForBook(target);
      } else {
        this.registry.activeBookId = null;
        this.saveRegistry();
      }
    }
  }

  private loadOrInitRegistry(): BookRegistryFile {
    if (existsSync(this.registryPath)) {
      try {
        const parsed = JSON.parse(
          readFileSync(this.registryPath, "utf8"),
        ) as BookRegistryFile;
        if (Array.isArray(parsed.books)) {
          return {
            activeBookId: parsed.activeBookId ?? null,
            books: parsed.books,
          };
        }
      } catch {
        // Fallback to auto-discovery
      }
    }

    // Auto-discover existing SQLite databases in .nove/ if present
    const discovered: BookProjectMeta[] = [];
    const candidates: Array<{
      id: string;
      fallbackTitle: string;
      fallbackGenre: string;
      sqliteRel: string;
      exportRel: string;
    }> = [
      {
        id: "book-scifi-demo",
        fallbackTitle: "深空遗响",
        fallbackGenre: "硬科幻 / 深空悬疑",
        sqliteRel: ".nove/test-multigenre/scifi/novel.sqlite",
        exportRel: ".nove/test-multigenre/scifi/exports",
      },
      {
        id: "book-romance-demo",
        fallbackTitle: "谈判桌下的风平浪静",
        fallbackGenre: "都市言情 / 职场博弈",
        sqliteRel: ".nove/test-multigenre/romance/novel.sqlite",
        exportRel: ".nove/test-multigenre/romance/exports",
      },
      {
        id: "book-default",
        fallbackTitle: this.baseConfig.project.title || "默认小说项目",
        fallbackGenre: "综合长篇",
        sqliteRel: ".nove/novel.sqlite",
        exportRel: ".nove/exports",
      },
    ];

    const now = Date.now();
    for (const c of candidates) {
      const absSqlite = resolve(this.rootDir, c.sqliteRel);
      if (!existsSync(absSqlite)) continue;
      try {
        const tmpStore = new NovelSqliteStore(absSqlite);
        const hasData =
          tmpStore.hasCommittedGenesis() ||
          tmpStore.getLatestCommittedChapterNumber() > 0 ||
          tmpStore.listBlueprintRuns().length > 0;
        const roadmap = tmpStore.getBookRoadmap();
        const profile = tmpStore.getAuthorProfile();
        tmpStore.close();

        if (hasData) {
          discovered.push({
            bookId: c.id,
            title: c.fallbackTitle,
            genre:
              profile?.toneBenchmarks?.slice(0, 2).join(" / ") ||
              c.fallbackGenre,
            sqlitePath: absSqlite,
            exportDir: resolve(this.rootDir, c.exportRel),
            createdAt: now,
            lastOpenedAt: now,
          });
        }
      } catch {
        // Ignore invalid sqlite file
      }
    }

    const initial: BookRegistryFile = {
      activeBookId: discovered[0]?.bookId ?? null,
      books: discovered,
    };
    this.saveRegistryFile(initial);
    return initial;
  }

  private saveRegistryFile(reg: BookRegistryFile): void {
    mkdirSync(dirname(this.registryPath), { recursive: true });
    writeFileSync(
      this.registryPath,
      `${JSON.stringify(reg, null, 2)}\n`,
      "utf8",
    );
  }

  private saveRegistry(): void {
    this.saveRegistryFile(this.registry);
  }

  private mountHostForBook(book: BookProjectMeta): DefaultNovelEngineHost {
    if (this.hostUnsubscribe) {
      this.hostUnsubscribe();
      this.hostUnsubscribe = null;
    }

    const bookConfig: NoveConfig = {
      ...structuredClone(this.baseConfig),
      project: {
        ...this.baseConfig.project,
        title: book.title,
      },
      workspace: {
        ...this.baseConfig.workspace,
        sqlitePath: book.sqlitePath,
        exportDir: book.exportDir,
      },
    };

    const host = new DefaultNovelEngineHost({
      config: bookConfig,
      projectRootDir: this.rootDir,
    });

    this.activeHost = host;
    this.hostUnsubscribe = host.subscribe((ev) => {
      for (const listener of this.listeners) {
        listener(ev);
      }
    });

    return host;
  }

  subscribe(listener: (event: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getHost(): DefaultNovelEngineHost | null {
    return this.activeHost;
  }

  listBooks(): BookProjectMeta[] {
    return [...this.registry.books].sort(
      (a, b) => b.lastOpenedAt - a.lastOpenedAt,
    );
  }

  getActiveBook(): BookProjectMeta | null {
    if (!this.registry.activeBookId) return null;
    return (
      this.registry.books.find(
        (b) => b.bookId === this.registry.activeBookId,
      ) ?? null
    );
  }

  async createBook(input: {
    title: string;
    genre?: string;
  }): Promise<BookProjectMeta> {
    if (this.activeHost) {
      await this.activeHost.shutdown();
      this.activeHost = null;
    }

    const bookId = `book-${Date.now()}-${randomUUID().slice(0, 6)}`;
    const bookDir = join(this.rootDir, ".nove", "books", bookId);
    mkdirSync(bookDir, { recursive: true });

    const now = Date.now();
    const meta: BookProjectMeta = {
      bookId,
      title: input.title.trim() || "未命名长篇小说",
      genre: input.genre?.trim() || "未分类题材",
      sqlitePath: join(bookDir, "novel.sqlite"),
      exportDir: join(bookDir, "exports"),
      createdAt: now,
      lastOpenedAt: now,
    };

    this.registry.books.unshift(meta);
    this.registry.activeBookId = meta.bookId;
    this.saveRegistry();

    this.mountHostForBook(meta);
    return meta;
  }

  async switchBook(bookId: string): Promise<BookProjectMeta> {
    const target = this.registry.books.find((b) => b.bookId === bookId);
    if (!target) {
      throw new Error(`未找到书籍项目: ${bookId}`);
    }

    if (this.activeHost) {
      await this.activeHost.shutdown();
      this.activeHost = null;
    }

    target.lastOpenedAt = Date.now();
    this.registry.activeBookId = target.bookId;
    this.saveRegistry();

    this.mountHostForBook(target);
    return target;
  }

  async closeActiveBook(): Promise<void> {
    if (this.activeHost) {
      await this.activeHost.shutdown();
      this.activeHost = null;
    }
    if (this.hostUnsubscribe) {
      this.hostUnsubscribe();
      this.hostUnsubscribe = null;
    }
    this.registry.activeBookId = null;
    this.saveRegistry();
  }

  async deleteBook(bookId: string): Promise<void> {
    if (this.registry.activeBookId === bookId) {
      await this.closeActiveBook();
    }
    this.registry.books = this.registry.books.filter(
      (b) => b.bookId !== bookId,
    );
    if (!this.registry.activeBookId && this.registry.books.length > 0) {
      await this.switchBook(this.registry.books[0]!.bookId);
    } else {
      this.saveRegistry();
    }
  }

  getConfig(): {
    config: NoveConfig;
    readiness: ConfigReadinessStatus;
  } {
    return {
      config: this.baseConfig,
      readiness: checkConfigReadiness(this.baseConfig, this.configPath),
    };
  }

  async saveConfig(nextConfig: NoveConfig): Promise<{
    config: NoveConfig;
    readiness: ConfigReadinessStatus;
  }> {
    // Persist relative workspace defaults while saving provider/role/budget updates
    const toWrite: NoveConfig = {
      ...nextConfig,
      version: 1,
    };
    mkdirSync(dirname(this.configPath), { recursive: true });
    writeFileSync(
      this.configPath,
      `${JSON.stringify(toWrite, null, 2)}\n`,
      "utf8",
    );

    const reloaded = loadOrInitNoveConfig({
      projectRootDir: this.rootDir,
      configPath: this.configPath,
    });
    this.baseConfig = reloaded.config;

    // Re-mount active book host with updated model/provider configuration
    const activeBook = this.getActiveBook();
    if (activeBook) {
      if (this.activeHost) {
        await this.activeHost.shutdown();
      }
      this.mountHostForBook(activeBook);
    }

    return this.getConfig();
  }

  async shutdown(): Promise<void> {
    if (this.hostUnsubscribe) {
      this.hostUnsubscribe();
      this.hostUnsubscribe = null;
    }
    if (this.activeHost) {
      await this.activeHost.shutdown();
      this.activeHost = null;
    }
  }
}
