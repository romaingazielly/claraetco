
if (!customElements.get('highlighted-products')) {
  class HighlightedProducts extends HTMLElement {
    connectedCallback() {
      this.tabs = Array.from(this.querySelectorAll('[role="tab"]'));
      this.panels = this.querySelectorAll('[role="tabpanel"]');
      if (this.tabs.length === 0) return;

      this.listeners = new AbortController();
      const { signal } = this.listeners;

      this.tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => this.select(tab), { signal });
        tab.addEventListener(
          'keydown',
          (event) => {
            if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
            event.preventDefault();
            const step = event.key === 'ArrowRight' ? 1 : -1;
            this.select(this.tabs[(index + step + this.tabs.length) % this.tabs.length], true);
          },
          { signal }
        );
      });

      document.addEventListener(
        'shopify:block:select',
        (event) => {
          const tab = this.tabs.find((tab) => tab.id === `HighlightedProductsTab-${event.detail.blockId}`);
          if (tab) this.select(tab);
        },
        { signal }
      );
    }

    disconnectedCallback() {
      this.listeners?.abort();
    }

    select(activeTab, shouldFocus = false) {
      this.tabs.forEach((tab, index) => {
        const isSelected = tab === activeTab;
        tab.setAttribute('aria-selected', isSelected);
        tab.tabIndex = isSelected ? 0 : -1;
        const panel = this.panels[index];

        panel.hidden = !isSelected;
        if (isSelected) {
          panel.classList.remove('is-entering');
          void panel.offsetWidth;
          panel.classList.add('is-entering');
        }
      });

      this.style.setProperty('--hp-bg', activeTab.dataset.bg);
      this.dataset.contrast = activeTab.dataset.contrast;

      if (shouldFocus) activeTab.focus();
    }
  }

  customElements.define('highlighted-products', HighlightedProducts);
}
