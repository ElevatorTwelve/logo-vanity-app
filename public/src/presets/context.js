/**
 * Build the context object presets expect from an engine that holds a logo. The single implementation of
 * `fitDistance`, shared by the app, thumbnails and tests; it frames for the aspect of the engine's current output size.
 * @param {import('../engine.js').Engine} engine
 * @returns {import('./index.js').PresetContext}
 */
export function presetContext(engine) {
  const { fit } = engine.parsed;
  const seq = engine.getSequence();
  const lp = seq.logo;
  const aspect = seq.meta.width / seq.meta.height;
  return {
    parts: engine.getParts().map((p) => ({ id: p.id, name: p.name, color: p.color, center: p.center })),
    width: lp.fitWidth,
    height: fit.height * fit.scale,
    aspect,
    fitDistance: (fov, fill = 0.6, at = aspect) => lp.fitWidth / fill / (2 * Math.tan((fov * Math.PI) / 360) * at),
  };
}
