import { isTauri } from '@tauri-apps/api/core';
import { Store } from '@tauri-apps/plugin-store';
import { sanitizeSession, type SessionLog } from './session';

// Ended sessions, kept only on this device: a JSON file on the Mac,
// IndexedDB in the browser
const STORE_PATH = 'fermata-sessions.json';
const DB_NAME = 'fermata';
const DB_STORE = 'sessions';

let store: Store | null = null;
let dbPromise: Promise<IDBDatabase> | null = null;

async function getStore(): Promise<Store> {
	if (!store) store = await Store.load(STORE_PATH);
	return store;
}

function getDb(): Promise<IDBDatabase> {
	if (!dbPromise) {
		dbPromise = new Promise((resolve, reject) => {
			const request = indexedDB.open(DB_NAME, 1);
			request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE, { keyPath: 'id' });
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	}
	return dbPromise;
}

function done<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

export async function loadSessions(): Promise<SessionLog[]> {
	try {
		let raw: unknown[];
		if (isTauri()) {
			raw = (await (await getStore()).get<unknown[]>('sessions')) ?? [];
		} else {
			const db = await getDb();
			raw = await done(db.transaction(DB_STORE).objectStore(DB_STORE).getAll());
		}
		return raw
			.map(sanitizeSession)
			.filter((log): log is SessionLog => !!log && log.segments.length > 0)
			.sort((a, b) => a.segments[0].start - b.segments[0].start);
	} catch (err) {
		console.warn('Failed to load session history:', err);
		return [];
	}
}

// Adds a session, or replaces the one with the same id (after a trim)
export async function saveSession(log: SessionLog): Promise<void> {
	const copy: SessionLog = JSON.parse(JSON.stringify(log));
	try {
		if (isTauri()) {
			const s = await getStore();
			const sessions = ((await s.get<SessionLog[]>('sessions')) ?? []).filter((l) => l.id !== copy.id);
			sessions.push(copy);
			await s.set('sessions', sessions);
			await s.save();
		} else {
			const db = await getDb();
			const tx = db.transaction(DB_STORE, 'readwrite');
			await done(tx.objectStore(DB_STORE).put(copy));
		}
	} catch (err) {
		console.warn('Failed to save session:', err);
	}
}

export async function deleteSession(id: string): Promise<void> {
	try {
		if (isTauri()) {
			const s = await getStore();
			const sessions = ((await s.get<SessionLog[]>('sessions')) ?? []).filter((l) => l.id !== id);
			await s.set('sessions', sessions);
			await s.save();
		} else {
			const db = await getDb();
			await done(db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).delete(id));
		}
	} catch (err) {
		console.warn('Failed to delete session:', err);
	}
}
