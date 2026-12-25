import { renderProject } from './exporter.js?v=source-fps';

const button = document.getElementById('confirmExport');
const exportButton = document.getElementById('exportBtn');
const note = document.getElementById('exportNote');
const modal = document.getElementById('exportDialog');
note.textContent = 'MP4 · render fotograma a fotograma. Puede tardar más que la duración del vídeo.';
exportButton.addEventListener('click', () => {
  note.textContent = 'MP4 · render fotograma a fotograma. Puede tardar más que la duración del vídeo.';
});
button.onclick = async (event) => {
  event.preventDefault();
  if (exportButton.disabled) return;
  modal.close();
  exportButton.disabled = true;
  const label = exportButton.textContent;
  const state = window.getVideoEditorState();
  try {
    const blob = await renderProject({
      ...state,
      onProgress: percent => {
        exportButton.textContent = 'Exportando ' + percent + '%';
      }
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'video-linea-tiempo.mp4';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    const size = blob.size >= 1048576
      ? (blob.size / 1048576).toFixed(1) + ' MB'
      : Math.round(blob.size / 1024) + ' KB';
    window.toast('MP4 exportado. ' + size);
  } catch (error) {
    console.error(error);
    window.toast('Exportación detenida: ' + (error?.message || error));
  } finally {
    exportButton.disabled = false;
    exportButton.textContent = label;
  }
};
