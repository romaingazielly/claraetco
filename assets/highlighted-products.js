/**
 * <highlighted-products>
 * Section « Produits en avant » : onglets produit avec transition de couleur
 * de fond et adaptation automatique du contraste.
 */
if (!customElements.get('highlighted-products')) {
  class HighlightedProducts extends HTMLElement {
    connectedCallback() {
      this.tabs = Array.from(this.querySelectorAll('[role="tab"]'));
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
            const nextTab = this.tabs[(index + step + this.tabs.length) % this.tabs.length];
            this.select(nextTab, true);
          },
          { signal }
        );
      });

      document.addEventListener(
        'shopify:block:select',
        (event) => {
          const tab = document.getElementById(`HighlightedProductsTab-${event.detail.blockId}`);
          if (tab && this.tabs.includes(tab)) {
            this.select(tab);
          }
        },
        { signal }
      );
    }

    disconnectedCallback() {
      this.listeners?.abort();
    }

    select(activeTab, shouldFocus = false) {
      this.tabs.forEach((tab) => {
        const isSelected = tab === activeTab;
        tab.setAttribute('aria-selected', isSelected ? 'true' : 'false');
        tab.tabIndex = isSelected ? 0 : -1;

        const panelId = tab.getAttribute('aria-controls');
        const panel = panelId ? document.getElementById(panelId) : null;
        if (!panel) return;

        panel.hidden = !isSelected;
        if (isSelected) {
          panel.classList.remove('is-entering');
          void panel.offsetWidth;
          panel.classList.add('is-entering');
        }
      });

      const bg = activeTab.getAttribute('data-bg');
      const contrast = activeTab.getAttribute('data-contrast');
      if (bg) this.style.setProperty('--hp-bg', bg);
      if (contrast) this.setAttribute('data-contrast', contrast);

      if (shouldFocus) activeTab.focus();
    }
  }

  customElements.define('highlighted-products', HighlightedProducts);
}
