const COLORS = ['#ffd34d', '#37d18b', '#4f9bff', '#ff6fa3', '#b18cff', '#ff9d42'];

/** Confetti, for a deal or a saved policy. */
export function celebrate() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (let i = 0; i < 110; i++) {
    const piece = document.createElement('i');
    const side = i % 2 ? 1 : -1;
    Object.assign(piece.style, {
      position: 'fixed', zIndex: '60', pointerEvents: 'none', bottom: '12%', left: side > 0 ? '15%' : '80%',
      width: `${6 + Math.random() * 6}px`, height: `${8 + Math.random() * 8}px`, borderRadius: i % 3 ? '2px' : '50%', background: COLORS[i % COLORS.length],
    });
    document.body.append(piece);
    const x = side * (Math.random() * 45 - 5);
    const up = 35 + Math.random() * 45;
    piece.animate([
      { transform: 'translate(0, 0)', opacity: 1 },
      { transform: `translate(${x * 0.8}vw, -${up}vh) rotate(${Math.random() * 500}deg)`, opacity: 1, offset: 0.4, easing: 'ease-in' },
      { transform: `translate(${x * 1.2}vw, 20vh) rotate(${Math.random() * 1200}deg)`, opacity: 0.8 },
    ], { duration: 2000 + Math.random() * 1400, easing: 'cubic-bezier(.1,.8,.3,1)' }).onfinish = () => piece.remove();
  }
}
