/**
 * The settings dialog and its tabs. onTab(name): called with the tab that comes into view and with null when the dialog closes.
 * Opens on the tab that was used last.
 */
export function createSettingsScreen({ onTab }) {
  const dialog = document.querySelector('#settings'), body = dialog.querySelector('.settings-body');
  const tabs = [...dialog.querySelectorAll('[role=tab]')], nameOf = (tab) => tab.id.replace('tab-', '');
  let current = tabs[0];

  function select(tab) {
    current = tab;
    for (const other of tabs) {
      const active = other === tab;
      other.setAttribute('aria-selected', String(active)); other.tabIndex = active ? 0 : -1;
      document.getElementById(other.getAttribute('aria-controls')).hidden = !active;
    }
    body.scrollTop = 0;
    if (dialog.open) onTab(nameOf(tab));
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', ({ key }) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[key];
      if (!step) return;
      const next = tabs[(i + step + tabs.length) % tabs.length];
      select(next); next.focus();
    });
  });
  dialog.addEventListener('close', () => onTab(null));
  select(current);

  return {
    open() { dialog.showModal(); select(current); current.focus(); },
    /** Name of the tab in view, null while the dialog is closed. */
    get tab() { return dialog.open ? nameOf(current) : null; },
  };
}
