// The web version's stand-in for the menu bar: the time shows in the tab title.
// The tab icon always stays the fermata from index.html.
export function updateBrowserTab(time: string): void {
	document.title = `${time} · Fermata`;
}
