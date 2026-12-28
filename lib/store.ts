import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
const dir = path.join(process.cwd(), "data");
export async function readRows<T>(name: string): Promise<T[]> { await mkdir(dir, { recursive: true }); try { return JSON.parse(await readFile(path.join(dir, `${name}.json`), "utf8")) as T[]; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; } }
export async function writeRows<T>(name: string, rows: T[]) { await mkdir(dir, { recursive: true }); await writeFile(path.join(dir, `${name}.json`), JSON.stringify(rows, null, 2), "utf8"); }
