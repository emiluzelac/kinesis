// Leave the original file links usable in older browsers and without JavaScript.
const viewer = document.querySelector('.viewer');
if (viewer?.showModal) {
  const title = viewer.querySelector('h2');
  const frame = viewer.querySelector('.viewer-image');
  const zoom = viewer.querySelector('.zoom');
  const close = viewer.querySelector('.close');
  let opener;

  for (const link of document.querySelectorAll('.screenshot')) {
    link.setAttribute('aria-haspopup', 'dialog');
    link.addEventListener('click', event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      opener = link;
      title.textContent = link.dataset.title;
      const image = link.querySelector('img').cloneNode();
      image.loading = 'eager';
      image.draggable = false;
      frame.replaceChildren(image);
      viewer.showModal();
    });
  }

  // Keep the point the reader tapped in view. The toolbar zooms toward the center.
  function toggleZoom(x = 0.5, y = 0.5) {
    const image = frame.firstElementChild;
    const fitted = image.clientWidth;
    if (viewer.toggleAttribute('data-zoomed')) {
      image.style.width = Math.max(fitted * 2, Math.min(image.naturalWidth, 1050)) + 'px';
      frame.tabIndex = 0;
      frame.scrollLeft = x * image.clientWidth - frame.clientWidth / 2;
      frame.scrollTop = y * image.clientHeight - frame.clientHeight / 2;
    } else {
      image.style.removeProperty('width');
      frame.removeAttribute('tabindex');
    }
  }
  zoom.addEventListener('click', () => toggleZoom());
  // Touch devices already pan a scrollable region. Support mouse dragging too.
  let drag;
  frame.addEventListener('pointerdown', event => {
    drag = null;
    if (event.pointerType !== 'mouse' || event.button || !viewer.hasAttribute('data-zoomed')) return;
    if (event.target !== frame.firstElementChild) return;
    drag = { x: event.clientX, y: event.clientY, left: frame.scrollLeft, top: frame.scrollTop };
    event.target.setPointerCapture(event.pointerId);
  });
  frame.addEventListener('pointermove', event => {
    if (!drag || !event.target.hasPointerCapture(event.pointerId)) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    frame.scrollTo(drag.left - dx, drag.top - dy);
  });
  frame.addEventListener('click', event => {
    if (drag?.moved) return;
    if (event.target.tagName !== 'IMG') return;
    const rect = event.target.getBoundingClientRect();
    toggleZoom((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
  });
  close.addEventListener('click', () => viewer.close());
  viewer.addEventListener('click', event => {
    if (event.target === viewer) viewer.close();
  });
  viewer.addEventListener('close', () => {
    viewer.removeAttribute('data-zoomed');
    frame.removeAttribute('tabindex');
    frame.replaceChildren();
    opener.focus({ preventScroll: true });
  });
}
