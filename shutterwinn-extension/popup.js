const accessButton = document.getElementById('enableAccess');
const accessStatus = document.getElementById('accessStatus');
const permissionGroups = [
  {
    field: document.getElementById('libraryAccess'),
    origins: ['https://photos.google.com/*'],
  },
  {
    field: document.getElementById('downloadAccess'),
    origins: ['https://*.googleusercontent.com/*', 'https://photos.fife.usercontent.google.com/*', 'https://lh3.google.com/*'],
  },
];
let missingOrigins = permissionGroups.flatMap(({ origins }) => origins);
let requesting = false;
let refreshId = 0;

async function refreshAccess(note) {
  const id = ++refreshId;
  try {
    const missing = await Promise.all(permissionGroups.map(async ({ origins }) => {
      const granted = await Promise.all(origins.map((origin) => chrome.permissions.contains({ origins: [origin] })));
      return origins.filter((_, index) => !granted[index]);
    }));
    if (id !== refreshId) return;
    missingOrigins = missing.flat();
    permissionGroups.forEach(({ field, origins }, index) => {
      const count = missing[index].length;
      field.dataset.state = count ? 'missing' : 'allowed';
      field.textContent = count === 0 ? 'Allowed' : count === origins.length ? 'Needs permission' : 'Partially allowed';
    });
    accessButton.disabled = requesting || missingOrigins.length === 0;
    accessButton.hidden = !missingOrigins.length;
    accessButton.textContent = 'Enable Google Photos access';
    accessStatus.textContent = missingOrigins.length
      ? note || 'Enable the missing permissions to import photos.'
      : 'You’re ready to import photos in ShutterWinn.';
  } catch {
    if (id !== refreshId) return;
    missingOrigins = null;
    permissionGroups.forEach(({ field }) => {
      delete field.dataset.state;
      field.textContent = 'Unavailable';
    });
    accessButton.hidden = false;
    accessButton.textContent = 'Check again';
    accessButton.disabled = requesting;
    accessStatus.textContent = 'Could not check permissions. Try checking again.';
  }
}

accessButton.addEventListener('click', async () => {
  if (requesting) return;
  if (!missingOrigins) {
    accessButton.disabled = true;
    return refreshAccess();
  }
  if (!missingOrigins.length) return;
  ++refreshId;
  requesting = true;
  accessButton.disabled = true;
  accessButton.textContent = 'Requesting access…';
  accessStatus.textContent = 'Waiting for the browser permission prompt…';
  let note;
  try {
    if (!await chrome.permissions.request({ origins: missingOrigins })) {
      note = 'Access was not granted. Try again or check the extension’s Site access settings.';
    }
  } catch {
    note = 'Could not request access. Check the extension’s Site access settings.';
  } finally {
    requesting = false;
    await refreshAccess(note);
  }
});

for (const event of [chrome.permissions.onAdded, chrome.permissions.onRemoved]) {
  event.addListener(() => { if (!requesting) void refreshAccess(); });
}
void refreshAccess();
