/**
 * <media-carousel>
 * Carousel média : 5 slides max, chaque slide accepte une image ou une vidéo.
 * La vidéo d'une slide ne démarre que lorsque cette slide devient active
 * ET que la section est visible à l'écran.
 *
 * Stratégie de chargement des vidéos :
 * - Toutes sont rendues en `preload="none"`, avec leur image d'aperçu dans un
 *   <img> placé dessous : c'est cette image qui s'affiche d'abord (et qui compte
 *   pour le LCP). Aucun octet de vidéo n'est demandé à l'analyse du HTML.
 * - Rien ne se charge tant que l'image de la première slide n'est pas arrivée
 *   et que la section n'approche pas de l'écran.
 * - Ensuite, seule la slide active est téléchargée et lue ; ses deux voisines
 *   ne chargent que leurs métadonnées, les autres rien.
 * - Économie de données, connexion 2G ou animations réduites : aucune vidéo,
 *   les images d'aperçu restent seules.
 *
 * Défilement automatique (dès qu'il y a au moins deux slides) :
 * - une slide image reste affichée la durée réglée ;
 * - une slide vidéo lit sa vidéo une seule fois, puis passe à la suivante,
 *   même si la lecture en boucle est activée ;
 * - si la vidéo ne peut pas être lue (lecture automatique refusée, fichier en
 *   erreur), la slide repasse sur la durée réglée pour ne pas bloquer le
 *   carrousel.
 * Avec une seule slide, il n'y a pas de défilement : la vidéo suit le réglage
 * de lecture en boucle.
 */
class MediaCarousel extends HTMLElement {
  connectedCallback() {
    this.track = this.querySelector('[data-media-carousel-track]');
    this.slides = Array.from(this.querySelectorAll('.media-carousel__slide'));
    this.dots = Array.from(this.querySelectorAll('[data-media-carousel-dot]'));

    if (!this.track || this.slides.length === 0) return;

    // Coupe d'un coup tous les écouteurs posés hors de l'élément (document,
    // fenêtre, media query) : ils survivraient sinon à la suppression ou au
    // rechargement de la section dans l'éditeur de thème.
    this.listeners = new AbortController();

    this.currentIndex = 0;
    this.highlightedIndex = -1;
    this.isInViewport = false;
    this.isNearViewport = false;
    this.mediaReleased = false;
    this.isPaused = false;
    this.editorHold = false;
    this.programmaticScroll = false;
    this.autoplayTimer = null;
    this.scrollTimer = null;
    this.scrollRaf = null;
    this.mediaRaf = null;
    this.idleHandle = null;

    this.autoplayDelay = (parseFloat(this.dataset.speed) || 5) * 1000;
    this.autoplayRemaining = this.autoplayDelay;
    this.pauseOnHover = this.dataset.pauseOnHover !== 'false';
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.autoplayEnabled = this.dataset.autoplay === 'true' && this.slides.length > 1 && !this.reducedMotion;

    // Visiteur qui demande à économiser ses données, ou qui ne veut pas
    // d'animation : les vidéos ne sont ni téléchargées ni lues.
    const connection = navigator.connection;
    const savesData = Boolean(connection && (connection.saveData || /2g$/.test(connection.effectiveType || '')));
    this.posterOnly = this.reducedMotion || savesData;
    this.classList.toggle('media-carousel--poster-only', this.posterOnly);

    // Point de rupture desktop du thème. Interrogé via matchMedia plutôt que
    // via `offsetParent`, qui forcerait un recalcul de mise en page.
    this.desktopQuery = window.matchMedia('(min-width: 750px)');

    this.prepareVideos();
    this.bindEvents();
    this.setActive(0, { force: true });
    this.observeViewport();
    this.releaseMediaAfterFirstPoster();
  }

  disconnectedCallback() {
    this.clearAutoplayTimer();
    clearTimeout(this.scrollTimer);
    if (this.scrollRaf !== null) cancelAnimationFrame(this.scrollRaf);
    if (this.mediaRaf !== null) cancelAnimationFrame(this.mediaRaf);
    if (this.idleHandle !== null && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(this.idleHandle);
    }
    if (this.viewportObserver) this.viewportObserver.disconnect();
    if (this.proximityObserver) this.proximityObserver.disconnect();
    if (this.resizeObserver) this.resizeObserver.disconnect();
    // Absent si la section n'avait aucune slide (`connectedCallback` interrompu).
    if (this.listeners) this.listeners.abort();
  }

  /* ------------------------------------------------------------------ Vidéos */

  prepareVideos() {
    // Vidéos de chaque slide, relevées une fois : elles sont parcourues à chaque
    // changement de slide.
    this.videos = this.slides.map((slide) => Array.from(slide.querySelectorAll('video')));

    this.videos.flat().forEach((video) => {
      // L'attribut `muted` n'est pris en compte qu'à la création de l'élément ;
      // on le réapplique au cas où l'éditeur de thème l'aurait posé après coup.
      if (video.hasAttribute('muted')) video.muted = true;

      // Défilement automatique : chaque vidéo n'est lue qu'une fois, sa fin
      // déclenche le passage à la slide suivante.
      if (this.autoplayEnabled) video.loop = false;

      video.addEventListener('ended', () => this.onVideoEnded(video));
      video.addEventListener('playing', () => video.classList.remove('media-carousel__video--blocked'));

      // Fichier introuvable ou illisible : l'erreur est émise sur la <source>.
      const source = video.querySelector('source');
      if (source) source.addEventListener('error', () => this.onVideoBlocked(video));
    });
  }

  /**
   * Le script s'exécute dès la fin de l'analyse du HTML. Démarrer la vidéo à ce
   * moment-là la mettrait en concurrence avec l'image de la première slide
   * (l'élément LCP) et le reste des ressources critiques : on attend que cette
   * image soit affichée, puis la fin du chargement de la page — sans dépasser
   * 2,5 s, des scripts tiers pouvant retarder `load` indéfiniment.
   */
  releaseMediaAfterFirstPoster() {
    const release = () => {
      if (this.mediaReleased || !this.isConnected) return;
      this.mediaReleased = true;
      this.updateVideoPlayback();
      this.whenIdle(() => this.warmNeighbours());
    };

    const afterPoster = () => {
      if (document.readyState === 'complete') {
        release();
        return;
      }
      window.addEventListener('load', release, { once: true, signal: this.listeners.signal });
      setTimeout(release, 2500);
    };

    const poster = Array.from(this.slides[0].querySelectorAll('[data-viewport] img')).find((img) =>
      this.isDisplayed(img)
    );

    if (!poster || poster.complete) {
      afterPoster();
    } else {
      poster.addEventListener('load', afterPoster, { once: true });
      poster.addEventListener('error', afterPoster, { once: true });
    }
  }

  videosOf(index) {
    return this.videos[index] || [];
  }

  /**
   * Variantes desktop et mobile d'un média coexistent dans le DOM, l'une des
   * deux étant en `display: none`. Indique si l'élément (vidéo, image) fait
   * partie de celle qui est affichée, sans lire la mise en page.
   */
  isDisplayed(element) {
    const wrapper = element.closest('[data-viewport]');
    const viewport = wrapper ? wrapper.dataset.viewport : 'any';
    if (viewport === 'any') return true;
    return viewport === 'desktop' ? this.desktopQuery.matches : !this.desktopQuery.matches;
  }

  visibleVideoOf(index) {
    return this.videosOf(index).find((video) => this.isDisplayed(video)) || null;
  }

  /**
   * Prépare la slide active et ses deux voisines : leurs images sont chargées,
   * leurs vidéos ne récupèrent que leurs métadonnées (durée, dimensions, début
   * du flux) pour démarrer vite sans télécharger trois fichiers entiers. Le
   * téléchargement complet est réservé à la slide en cours de lecture, voir
   * `updateVideoPlayback`. Rien n'est fait tant que la section est loin de
   * l'écran.
   */
  warmNeighbours() {
    if (!this.mediaReleased || !this.isNearViewport) return;

    const total = this.slides.length;
    const warm = new Set([(this.currentIndex - 1 + total) % total, this.currentIndex, (this.currentIndex + 1) % total]);

    this.slides.forEach((slide, index) => {
      const isWarm = warm.has(index);

      if (!this.posterOnly) {
        this.videosOf(index).forEach((video) => {
          // La vidéo en cours de lecture garde son `preload="auto"`.
          if (index === this.currentIndex && video.preload === 'auto') return;
          // Inutile de préparer une variante qui n'est pas affichée à ce format.
          const wanted = isWarm && this.isDisplayed(video) ? 'metadata' : 'none';
          if (video.preload !== wanted) video.preload = wanted;
        });
      }

      if (!isWarm) return;
      slide.querySelectorAll('img[loading="lazy"]').forEach((img) => {
        if (this.isDisplayed(img)) img.loading = 'eager';
      });
    });
  }

  updateVideoPlayback() {
    if (this.posterOnly) return;
    const canPlay = this.mediaReleased && this.isInViewport;

    this.videos.forEach((videos, index) => {
      const isActive = index === this.currentIndex;

      videos.forEach((video) => {
        if (isActive && canPlay && this.isDisplayed(video)) {
          if (video.preload !== 'auto') video.preload = 'auto';
          const played = video.play();
          if (played) {
            played.catch((error) => {
              // Lecture automatique refusée (mode économie d'énergie, son
              // actif…) : on masque la vidéo figée, l'image d'aperçu reste.
              if (error && error.name === 'NotAllowedError') {
                this.onVideoBlocked(video);
              }
            });
          }
        } else {
          if (!video.paused) video.pause();
          if (!isActive && video.currentTime > 0) video.currentTime = 0;
        }
      });
    });
  }

  /**
   * Fin de la vidéo de la slide active : on passe à la suivante. Si le
   * défilement est suspendu à ce moment-là (survol, focus, section hors écran),
   * `startAutoplay` s'en charge à la reprise.
   */
  onVideoEnded(video) {
    if (!this.canAutoplay()) return;
    if (video !== this.visibleVideoOf(this.currentIndex)) return;
    this.next();
  }

  /**
   * Vidéo impossible à lire : on la masque (l'image d'aperçu reste) et, si
   * c'est celle de la slide active, le minuteur prend le relais.
   */
  onVideoBlocked(video) {
    video.classList.add('media-carousel__video--blocked');
    if (video === this.visibleVideoOf(this.currentIndex)) this.startAutoplay();
  }

  /* --------------------------------------------------------------- Navigation */

  get slideWidth() {
    return this.track.clientWidth || 1;
  }

  indexFromScroll() {
    const index = Math.round(this.track.scrollLeft / this.slideWidth);
    return Math.min(this.slides.length - 1, Math.max(0, index));
  }

  goTo(index) {
    const target = Math.min(this.slides.length - 1, Math.max(0, index));
    // Empêche le défilement programmé de repasser par les points intermédiaires.
    this.programmaticScroll = true;
    this.setActive(target);
    this.track.scrollTo({
      left: target * this.slideWidth,
      behavior: this.reducedMotion ? 'auto' : 'smooth',
    });

    // Filet de sécurité : si la piste est déjà à la bonne position, aucun
    // évènement `scroll` n'est émis et le drapeau resterait bloqué.
    clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => this.commitScroll(), 700);
  }

  next() {
    this.goTo((this.currentIndex + 1) % this.slides.length);
  }

  /**
   * Bascule visuelle des points, sans toucher aux vidéos ni au défilement
   * automatique : appelée à chaque frame pendant un swipe pour un retour
   * immédiat, dès que le doigt passe la moitié de la slide.
   *
   * L'animation de remplissage repart d'elle-même : elle est portée par le
   * sélecteur `[aria-selected="true"]`, donc elle démarre sur le nouveau point.
   */
  highlightDot(index) {
    if (index === this.highlightedIndex) return;
    this.highlightedIndex = index;

    this.dots.forEach((dot, dotIndex) => {
      const isActive = dotIndex === index;
      dot.setAttribute('aria-selected', isActive ? 'true' : 'false');
      dot.tabIndex = isActive ? 0 : -1;
    });
  }

  setActive(index, { force = false } = {}) {
    if (index === this.currentIndex && !force) return;

    this.currentIndex = index;
    this.highlightDot(index);

    // `inert` retire les slides masquées de la navigation clavier. On l'évite
    // dans l'éditeur de thème, où il gênerait la sélection des blocs.
    if (!(window.Shopify && window.Shopify.designMode)) {
      this.slides.forEach((slide, slideIndex) => {
        slide.toggleAttribute('inert', slideIndex !== index && this.slides.length > 1);
      });
    }

    this.scheduleMediaUpdate();
  }

  /**
   * Le travail sur les médias (pause, remise à zéro — qui déclenche un seek —,
   * lecture d'une vidéo) peut bloquer le thread principal plusieurs dizaines de
   * millisecondes. Exécuté dans la même tâche que la mise à jour des points, il
   * retarde d'autant leur affichage : on l'exécute donc après le rendu.
   * Le préchargement des voisines, lui, attend un temps mort du navigateur.
   */
  scheduleMediaUpdate() {
    if (this.mediaRaf !== null) cancelAnimationFrame(this.mediaRaf);
    this.mediaRaf = requestAnimationFrame(() => {
      this.mediaRaf = null;
      setTimeout(() => {
        this.updateVideoPlayback();
        this.resetAutoplay();
        this.whenIdle(() => this.warmNeighbours());
      }, 0);
    });
  }

  whenIdle(callback) {
    if (typeof requestIdleCallback === 'function') {
      if (this.idleHandle !== null) cancelIdleCallback(this.idleHandle);
      this.idleHandle = requestIdleCallback(() => {
        this.idleHandle = null;
        callback();
      }, { timeout: 1200 });
    } else {
      setTimeout(callback, 300);
    }
  }

  /* ------------------------------------------------------ Défilement auto */

  canAutoplay() {
    return this.autoplayEnabled && this.isInViewport && !this.isPaused && !this.editorHold;
  }

  /**
   * Vidéo de la slide active dont on attend la fin au lieu d'un minuteur, ou
   * null : slide image, vidéos désactivées, vidéo illisible.
   */
  awaitedVideo() {
    if (this.posterOnly) return null;
    const video = this.visibleVideoOf(this.currentIndex);
    if (!video || video.classList.contains('media-carousel__video--blocked')) return null;
    return video;
  }

  resetAutoplay() {
    this.autoplayRemaining = this.autoplayDelay;
    this.startAutoplay();
  }

  startAutoplay() {
    this.clearAutoplayTimer();

    // Le point actif n'affiche un remplissage progressif que si la slide est
    // pilotée par un minuteur (pas quand on attend la fin d'une vidéo).
    const awaitedVideo = this.awaitedVideo();
    const timerDriven = this.autoplayEnabled && !awaitedVideo;
    this.dataset.autoplayRunning = timerDriven ? 'true' : 'false';
    this.classList.toggle('media-carousel--paused', !this.canAutoplay());

    if (!this.canAutoplay()) return;

    if (!timerDriven) {
      // La vidéo s'est terminée pendant une pause : on avance à la reprise.
      if (awaitedVideo.ended) this.next();
      return;
    }

    this.autoplayStartedAt = Date.now();
    this.autoplayTimer = setTimeout(() => this.next(), this.autoplayRemaining);
  }

  pauseAutoplay() {
    if (this.autoplayTimer) {
      this.autoplayRemaining = Math.max(0, this.autoplayRemaining - (Date.now() - this.autoplayStartedAt));
    }
    this.clearAutoplayTimer();
    this.classList.add('media-carousel--paused');
  }

  clearAutoplayTimer() {
    if (this.autoplayTimer) {
      clearTimeout(this.autoplayTimer);
      this.autoplayTimer = null;
    }
  }

  /* ------------------------------------------------------------ Évènements */

  /**
   * Pendant le défilement, les points suivent le doigt à la frame près ; les
   * traitements lourds attendent que le défilement soit terminé.
   */
  onScroll() {
    if (!this.programmaticScroll && this.scrollRaf === null) {
      this.scrollRaf = requestAnimationFrame(() => {
        this.scrollRaf = null;
        this.highlightDot(this.indexFromScroll());
      });
    }

    clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => this.commitScroll(), 90);
  }

  commitScroll() {
    clearTimeout(this.scrollTimer);
    this.programmaticScroll = false;
    this.setActive(this.indexFromScroll());
  }

  bindEvents() {
    const { signal } = this.listeners;

    this.track.addEventListener('scroll', () => this.onScroll(), { passive: true });

    // `scrollend` valide la slide dès l'arrêt réel du défilement, sans attendre
    // le minuteur de repli.
    if ('onscrollend' in window) {
      this.track.addEventListener('scrollend', () => this.commitScroll(), { passive: true });
    }

    this.dots.forEach((dot) => {
      dot.addEventListener('click', () => this.goTo(Number(dot.dataset.index)));
      dot.addEventListener('keydown', (event) => this.onDotKeydown(event));
    });

    if (this.pauseOnHover) {
      this.addEventListener('pointerenter', () => this.setPaused(true));
      this.addEventListener('pointerleave', () => this.setPaused(false));
    }

    this.addEventListener('focusin', () => this.setPaused(true));
    this.addEventListener('focusout', (event) => {
      if (!this.contains(event.relatedTarget)) this.setPaused(false);
    });

    // Pendant un swipe, on suspend le défilement automatique.
    this.track.addEventListener('touchstart', () => this.setPaused(true), { passive: true });
    this.track.addEventListener('touchend', () => this.setPaused(false), { passive: true });
    this.track.addEventListener('touchcancel', () => this.setPaused(false), { passive: true });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.pauseAutoplay();
        this.videosOf(this.currentIndex).forEach((video) => video.pause());
      } else {
        this.updateVideoPlayback();
        this.startAutoplay();
      }
    }, { signal });

    // Le passage desktop/mobile change la variante de média affichée.
    // La slide peut alors passer d'une vidéo à une image (ou l'inverse) : le
    // défilement automatique est relancé selon le nouveau média.
    this.desktopQuery.addEventListener(
      'change',
      () => {
        this.updateVideoPlayback();
        this.resetAutoplay();
        this.whenIdle(() => this.warmNeighbours());
      },
      { signal }
    );

    let lastWidth = this.slideWidth;
    this.resizeObserver = new ResizeObserver(() => {
      if (this.slideWidth === lastWidth) return;
      lastWidth = this.slideWidth;
      this.programmaticScroll = true;
      this.track.scrollTo({ left: this.currentIndex * this.slideWidth, behavior: 'auto' });
    });
    this.resizeObserver.observe(this.track);

    this.bindThemeEditor();
  }

  onDotKeydown(event) {
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const target = event.key === 'Home' ? 0 : this.dots.length - 1;
      this.goTo(target);
      this.dots[target].focus();
      return;
    }

    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const target = (this.currentIndex + step + this.dots.length) % this.dots.length;
    this.goTo(target);
    this.dots[target].focus();
  }

  setPaused(paused) {
    this.isPaused = paused;
    if (paused) {
      this.pauseAutoplay();
    } else {
      this.startAutoplay();
    }
  }

  observeViewport() {
    this.viewportObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          this.isInViewport = entry.isIntersecting;
          if (entry.isIntersecting) this.isNearViewport = true;
          this.updateVideoPlayback();
          if (entry.isIntersecting) {
            this.startAutoplay();
            this.whenIdle(() => this.warmNeighbours());
          } else {
            this.pauseAutoplay();
          }
        });
      },
      { threshold: 0.25 }
    );
    this.viewportObserver.observe(this);

    // Second seuil, un écran avant l'arrivée de la section : c'est à partir de
    // là seulement que les médias des slides commencent à être préparés.
    this.proximityObserver = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        this.isNearViewport = true;
        this.proximityObserver.disconnect();
        this.whenIdle(() => this.warmNeighbours());
      },
      { rootMargin: '100% 0px' }
    );
    this.proximityObserver.observe(this);
  }

  /* ------------------------------------------------- Éditeur de thème Shopify */

  bindThemeEditor() {
    if (!window.Shopify || !window.Shopify.designMode) return;

    const { signal } = this.listeners;

    document.addEventListener('shopify:block:select', (event) => {
      if (!this.contains(event.target)) return;
      const index = this.slides.indexOf(event.target.closest('.media-carousel__slide'));
      if (index === -1) return;
      this.editorHold = true;
      this.goTo(index);
      this.pauseAutoplay();
    }, { signal });

    document.addEventListener('shopify:block:deselect', (event) => {
      if (!this.contains(event.target)) return;
      this.editorHold = false;
      this.resetAutoplay();
    }, { signal });
  }
}

if (!customElements.get('media-carousel')) {
  customElements.define('media-carousel', MediaCarousel);
}
