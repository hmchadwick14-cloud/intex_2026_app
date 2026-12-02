export async function compress(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) throw new Error('Choose a JPEG, PNG or WebP photo under 20 MB.');
  const source = await createImageBitmap(file);
  try {
    if (source.width * source.height > 60000000) throw new Error('This photo is too large. Choose a smaller camera image.');
    let scale = Math.min(1, 1280 / Math.max(source.width, source.height));
    for (let attempt = 0; attempt < 5; attempt++) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(source.width * scale)); canvas.height = Math.max(1, Math.round(source.height * scale));
      canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', Math.max(.45, .78 - attempt * .08)));
      if (blob && blob.size <= 200 * 1024) return blob;
      scale *= .8;
    }
    throw new Error('Unable to reduce this photo below 200 KB. Choose another photo.');
  } finally { source.close(); }
}
