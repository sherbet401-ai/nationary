/*!
 * capture.js - screenshot affordance for the make.fun entry's screenshot build.
 *
 * The shipped site never sets ?capture=, so this file is inert for visitors:
 * it reads one query parameter, and with none present it returns immediately
 * and touches nothing.
 *
 * `index.html?capture=<frame>#<route>` turns the page into a deterministic
 * frame for scripts/capture.mjs:
 *
 *   - freezes Date (and therefore any "as of"/relative-time label) at
 *     2026-11-27T00:00:00Z and seeds Math.random, so two runs render alike;
 *   - turns off transitions, animations, smooth scrolling, the text caret and
 *     the scrollbar, and zeroes scroll position;
 *   - marks the document when fonts and images have settled, by setting
 *     <html data-capture-ready="1"> and window.__MF_CAPTURE_READY__ = true;
 *   - exposes window.__MF_CAPTURE__ = { frame, viewport, fixedTime } and the
 *     <html data-capture="<frame>"> attribute for CSS hooks.
 *
 * Optional markup hooks for the site (all no-ops without ?capture=):
 *   [data-capture-hide]     hidden in every capture frame
 *   [data-capture-only]     shown only in a capture frame
 *   html[data-capture]      styles scoped to capture frames
 *
 * It is safe to load twice (the page may include it and the capture script may
 * also inject it before the document starts): the second run returns at once.
 */
(function () {
  'use strict';

  if (window.__MF_CAPTURE__) return;

  var params = new URLSearchParams(window.location.search);
  var frame = params.get('capture');
  if (!frame) return;

  var FIXED_TIME = Date.UTC(2026, 10, 27, 0, 0, 0);

  /* Freeze the clock before any of the page's own scripts read it. */
  var NativeDate = Date;
  function FrozenDate() {
    if (arguments.length === 0) return new NativeDate(FIXED_TIME);
    var args = Array.prototype.slice.call(arguments);
    return new (Function.prototype.bind.apply(NativeDate, [null].concat(args)))();
  }
  FrozenDate.now = function () { return FIXED_TIME; };
  FrozenDate.parse = NativeDate.parse;
  FrozenDate.UTC = NativeDate.UTC;
  FrozenDate.prototype = NativeDate.prototype;
  window.Date = FrozenDate;

  /* Seed Math.random so any jitter or synthetic series repeats exactly. */
  var seed = 0x9e3779b9;
  Math.random = function () {
    seed ^= seed << 13; seed >>>= 0;
    seed ^= seed >>> 17;
    seed ^= seed << 5; seed >>>= 0;
    return seed / 4294967296;
  };

  var css = [
    '*,*::before,*::after{animation:none!important;transition:none!important;',
    'animation-delay:0s!important;animation-duration:0s!important;transition-delay:0s!important;transition-duration:0s!important}',
    'html{scroll-behavior:auto!important;caret-color:transparent!important}',
    '::-webkit-scrollbar{width:0!important;height:0!important}',
    '[data-capture-hide]{display:none!important}',
    ':focus{outline:none!important}'
  ].join('');

  function boot() {
    var root = document.documentElement;
    if (!root || root.getAttribute('data-capture')) return;
    var phone = window.innerWidth <= 480;

    root.setAttribute('data-capture', frame);
    root.setAttribute('data-capture-viewport', phone ? 'phone' : 'desktop');
    window.__MF_CAPTURE__ = { frame: frame, viewport: phone ? 'phone' : 'desktop', fixedTime: FIXED_TIME };

    var style = document.createElement('style');
    style.id = 'mf-capture-style';
    style.textContent = css;
    (document.head || root).appendChild(style);

    function resetScroll() {
      window.scrollTo(0, 0);
      if (document.scrollingElement) {
        document.scrollingElement.scrollTop = 0;
        document.scrollingElement.scrollLeft = 0;
      }
    }

    function markReady() {
      resetScroll();
      root.setAttribute('data-capture-ready', '1');
      window.__MF_CAPTURE_READY__ = true;
      root.dispatchEvent(new CustomEvent('mf-capture-ready', { detail: { frame: frame } }));
    }

    function settle() {
      var pendingImages = Array.prototype.filter.call(document.images, function (img) {
        return !img.complete;
      }).map(function (img) {
        return new Promise(function (resolve) {
          img.addEventListener('load', resolve, { once: true });
          img.addEventListener('error', resolve, { once: true });
        });
      });
      var fonts = (document.fonts && document.fonts.ready) ? document.fonts.ready : Promise.resolve();

      Promise.all([fonts].concat(pendingImages)).then(function () {
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            setTimeout(markReady, 150);
          });
        });
      });
    }

    if (document.readyState === 'complete') settle();
    else window.addEventListener('load', settle, { once: true });
  }

  if (document.documentElement) boot();
  else document.addEventListener('DOMContentLoaded', boot, { once: true });
})();
