import { isTauri } from '@tauri-apps/api/core';
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';

// System notifications: through the notification plugin on the Mac, and the
// browser's own notifications on the web

/**
 * Asks for permission if it hasn't been decided yet. True when notifications can be sent.
 */
export async function ensureNotificationPermission(): Promise<boolean> {
	try {
		if (isTauri()) {
			if (await isPermissionGranted()) return true;
			return (await requestPermission()) === 'granted';
		}
		if (!('Notification' in window)) return false;
		if (Notification.permission === 'granted') return true;
		if (Notification.permission === 'denied') return false;
		return (await Notification.requestPermission()) === 'granted';
	} catch {
		return false;
	}
}

export async function sendSystemNotification(title: string, body: string): Promise<void> {
	try {
		if (isTauri()) {
			if (await isPermissionGranted()) sendNotification({ title, body });
		} else if ('Notification' in window && Notification.permission === 'granted') {
			new Notification(title, { body, icon: '/icon-192.png' });
		}
	} catch (err) {
		console.warn('Failed to send a notification:', err);
	}
}
