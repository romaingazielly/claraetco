if (!customElements.get('gift-ideas')) {
  class GiftIdeas extends HTMLElement {
    connectedCallback() {
      this.filters = Array.from(this.querySelectorAll('.gift-ideas__filter'));
      this.cards = Array.from(this.querySelectorAll('.gift-ideas__card'));
      this.grid = this.querySelector('.gift-ideas__grid');
      this.emptyMessage = this.querySelector('.gift-ideas__empty');
      if (this.filters.length === 0) return;

      this.listeners = new AbortController();
      const { signal } = this.listeners;

      this.filters.forEach((filter) => {
        filter.addEventListener('click', () => this.select(filter), { signal });
      });

      document.addEventListener(
        'shopify:block:select',
        (event) => {
          const card = this.cards.find((card) => card.id === `GiftIdeasCard-${event.detail.blockId}`);
          if (!card) return;
          if (card.hidden) this.select(this.filters[0]);
          card.scrollIntoView({ block: 'nearest', inline: 'start' });
        },
        { signal }
      );
    }

    disconnectedCallback() {
      this.listeners?.abort();
    }

    select(activeFilter) {
      const { range } = activeFilter.dataset;
      let visibleCount = 0;

      this.filters.forEach((filter) => filter.setAttribute('aria-pressed', filter === activeFilter));
      this.cards.forEach((card) => {
        const isVisible = range === 'all' || card.dataset.range === range;
        card.hidden = !isVisible;
        if (isVisible) visibleCount += 1;
      });

      this.grid.scrollLeft = 0;
      this.emptyMessage.hidden = visibleCount > 0;
    }
  }

  customElements.define('gift-ideas', GiftIdeas);
}
