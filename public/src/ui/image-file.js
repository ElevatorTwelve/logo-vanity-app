/**
 * Read an uploaded PNG / JPG into a data URL small enough to live inside the project file:
 * images wider than `maxSide` are scaled down and re-encoded (PNG stays PNG when it fits, otherwise JPEG).
 * @param {File} file
 * @param {{maxSide?:number, maxBytes?:number}} [o]
 * @returns {Promise<{dataUrl:string,width:number,height:number}>}
 */
export async function readImageFile(file, { maxSide = 3072, maxBytes = 3_000_000 } = {}) {
  if (!/^image\/(png|jpeg)$/.test(file.type) && !/\.(png|jpe?g)$/i.test(file.name)) throw new Error('Use a PNG or JPG image.');
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('This image could not be read.'); });
  const { width, height } = bitmap;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const asIs = scale === 1 && file.size <= maxBytes;
  if (asIs) {
    bitmap.close();
    const dataUrl = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(new Error('This image could not be read.'));
      r.readAsDataURL(file);
    });
    return { dataUrl, width, height };
  }
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  let dataUrl = file.type === 'image/png' ? canvas.toDataURL('image/png') : '';
  for (const q of [0.9, 0.8, 0.7]) {
    if (dataUrl && dataUrl.length * 0.75 <= maxBytes) break;
    dataUrl = canvas.toDataURL('image/jpeg', q);
  }
  return { dataUrl, width: w, height: h };
}
