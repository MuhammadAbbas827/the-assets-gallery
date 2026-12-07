// Lightweight scroll-reveal helper (replaces GSAP + ScrollTrigger). Pure IntersectionObserver + CSS classes.
// Content is never hidden unless the browser supports IntersectionObserver and motion is allowed.
(function () {
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var observer = null;
  function getObserver() {
    if (observer || !('IntersectionObserver' in window)) return observer;
    observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('motion-in');
        observer.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
    return observer;
  }
  // reveal(elementOrList, { stagger: ms })
  function reveal(target, options) {
    if (reduce || !target) return;
    var io = getObserver(); if (!io) return;
    var list = target.nodeType ? [target] : Array.prototype.slice.call(target);
    var gap = (options && options.stagger) || 0;
    list.forEach(function (el, i) {
      if (!el || el.classList.contains('motion-in') || el.closest('[hidden]')) return;
      if (gap) el.style.setProperty('--motion-delay', (i * gap) + 'ms');
      el.classList.add('motion-hidden');
      io.observe(el);
    });
  }
  window.tagMotion = { reveal: reveal, reduced: reduce };
})();
