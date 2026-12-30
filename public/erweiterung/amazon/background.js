// Klick auf das Symbol öffnet das Fenster der Erweiterung für den gerade sichtbaren Tab. Sonst läuft hier nichts.
chrome.action.onClicked.addListener((tab) => {
  chrome.windows.create({ url: chrome.runtime.getURL(`panel.html?tab=${tab.id ?? ""}`), type: "popup", width: 560, height: 760 });
});
