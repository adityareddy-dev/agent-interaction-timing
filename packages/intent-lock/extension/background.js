// IntentLock MV3 Background Service Worker — maintains browser-owned policy store
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({
    intentLockPolicyVersion: '0.1.0',
    defaultActionClass: 'consequential',
  });
});
