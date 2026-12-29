(() => {
  const steps = Object.freeze({ "air-sweeper": 45, firespitter: 90 });

  function directionStep(defId) {
    return steps[defId] || 0;
  }

  function normalizeFacing(defId, angle) {
    const step = directionStep(defId);
    const value = Number(angle);
    if (!step || !Number.isFinite(value)) return null;
    const normalized = ((value % 360) + 360) % 360;
    return (Math.round(normalized / step) * step) % 360;
  }

  function rotateFacing(defId, angle, degrees = 90) {
    return normalizeFacing(defId, Number(angle) + degrees);
  }

  function mirrorFacing(defId, angle) {
    return normalizeFacing(defId, 180 - Number(angle));
  }

  const api = Object.freeze({ directionStep, normalizeFacing, rotateFacing, mirrorFacing });
  if (typeof window !== "undefined") window.LAYOUT_UTILS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
