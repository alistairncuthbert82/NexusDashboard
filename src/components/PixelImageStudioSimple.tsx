import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Trash2, Copy, Check, X, Upload } from 'lucide-react';

interface GeneratedImage {
  id: string;
  imageUrl: string;
  prompt: string;
  createdAt: string;
  name: string;
}

interface GenerateResponse {
  id: string;
  imageUrl: string;
  name: string;
  contentType: string;
}

export default function PixelImageStudioSimple() {
  const [prompt, setPrompt] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [images, setImages] = useState<GeneratedImage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isHistoryLoading, setIsHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [failedImageIds, setFailedImageIds] = useState<Record<string, boolean>>({});
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [isClearingAll, setIsClearingAll] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<GeneratedImage | null>(null);
  const [filterText, setFilterText] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Load the persistent image history (newest first) from the backend.
  const loadHistory = useCallback(async (): Promise<boolean> => {
    setIsHistoryLoading(true);
    setHistoryError(null);

    try {
      const response = await fetch('/api/images/history');

      if (!response.ok) {
        throw new Error(`Failed to load image history (HTTP ${response.status})`);
      }

      const data = (await response.json()) as { images?: unknown };

      if (!data || !Array.isArray(data.images)) {
        throw new Error('Unexpected image history response');
      }

      const validImages = data.images.filter(
        (img): img is GeneratedImage => {
          if (!img || typeof img !== 'object') return false;
          const candidate = img as GeneratedImage;
          return (
            typeof candidate.id === 'string' &&
            candidate.id.length > 0 &&
            typeof candidate.imageUrl === 'string' &&
            typeof candidate.prompt === 'string' &&
            typeof candidate.name === 'string' &&
            typeof candidate.createdAt === 'string'
          );
        }
      );

      // Always display newest images first.
      validImages.sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );

      setImages(validImages);
      return true;
    } catch (err) {
      setHistoryError(
        err instanceof Error ? err.message : 'Unable to load image history'
      );
      return false;
    } finally {
      setIsHistoryLoading(false);
    }
  }, []);

  // Fetch history every time PIXEL Image Studio opens (on mount).
  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  // Close the lightbox when Escape is pressed.
  useEffect(() => {
    if (!lightboxImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImage(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxImage]);

  const handleGenerate = async () => {
    const cleanPrompt = prompt.trim();

    if (!cleanPrompt || isGenerating) return;

    setIsGenerating(true);
    setError(null);

    try {
      const response = await fetch('/api/images/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          prompt: cleanPrompt
        })
      });

      if (!response.ok) {
        throw new Error(
          `Image generation failed (HTTP ${response.status})`
        );
      }

      const data: GenerateResponse = await response.json();

      if (!data.id || !data.imageUrl) {
        throw new Error('Invalid image generation response');
      }

      // Refresh the gallery from the persistent history API.
      const refreshed = await loadHistory();

      if (!refreshed) {
        // History refresh failed — keep the new image visible locally
        // so the user never loses a successful generation.
        const newImage: GeneratedImage = {
          id: data.id,
          imageUrl: data.imageUrl,
          prompt: cleanPrompt,
          createdAt: new Date().toISOString(),
          name: data.name || 'generated-image.png'
        };

        setImages(prev => [newImage, ...prev]);
        setError(
          'Image created, but the gallery refresh failed. ' +
          'The new image is shown in your gallery below.'
        );
      }

    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to generate image'
      );
    } finally {
      setIsGenerating(false);
    }
  };

  // ── Upload a local image file into the gallery ─────────────────────────────
  const handleUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    if (!file.type.startsWith('image/')) {
      setError('Only image files can be uploaded');
      return;
    }

    setUploading(true);
    setError(null);

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });

      const base64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl;

      const response = await fetch('/api/images/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          mimeType: file.type,
          dataBase64: base64
        })
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error((data as { message?: string }).message || `Upload failed (HTTP ${response.status})`);
      }

      // Refresh the gallery from the persistent history API.
      const refreshed = await loadHistory();
      if (!refreshed) {
        setError('Image uploaded, but the gallery refresh failed. It will appear on your next visit.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload image');
    } finally {
      setUploading(false);
    }
  };

  const handleDownload = async (image: GeneratedImage) => {
    try {
      const response = await fetch(image.imageUrl);

      if (!response.ok) {
        throw new Error('Image download failed');
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);

      const link = document.createElement('a');
      link.href = url;
      link.download = image.name;

      document.body.appendChild(link);
      link.click();
      link.remove();

      URL.revokeObjectURL(url);

    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to download image'
      );
    }
  };

  // ── Delete a single image ─────────────────────────────────────────────────
  const handleDelete = async (image: GeneratedImage) => {
    if (!window.confirm(`Delete "${image.prompt}"?\nThis cannot be undone.`)) return;

    setDeletingIds(prev => new Set(prev).add(image.id));
    setError(null);

    try {
      const response = await fetch(`/api/images/${image.id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(`Delete failed (HTTP ${response.status})`);
      setImages(prev => prev.filter(img => img.id !== image.id));
      setLightboxImage(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete image');
    } finally {
      setDeletingIds(prev => {
        const next = new Set(prev);
        next.delete(image.id);
        return next;
      });
    }
  };

  // ── Clear the entire gallery ──────────────────────────────────────────────
  const handleClearAll = async () => {
    if (images.length === 0) return;
    if (!window.confirm(`Delete all ${images.length} image(s)?\nThis cannot be undone.`)) return;

    setIsClearingAll(true);
    setError(null);

    try {
      const results = await Promise.allSettled(
        images.map(img => fetch(`/api/images/${img.id}`, { method: 'DELETE' }))
      );
      const failures = results.filter(
        (r) =>
          r.status === 'rejected' ||
          (r.status === 'fulfilled' && !(r as { value: Response }).value?.ok)
      ).length;

      setImages([]);
      if (failures > 0) {
        setError(`${failures} image(s) could not be deleted. The rest were removed from your gallery.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear gallery');
    } finally {
      setIsClearingAll(false);
    }
  };

  // ── Copy image URL to clipboard ──────────────────────────────────────────
  const handleCopyUrl = async (image: GeneratedImage) => {
    try {
      const url = `${window.location.origin}${image.imageUrl}`;
      await navigator.clipboard.writeText(url);
      setCopiedId(image.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setError('Unable to copy URL to clipboard');
    }
  };

  // ── Filtered gallery (derived) ───────────────────────────────────────────
  const filteredImages = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return images;
    return images.filter(img => img.prompt.toLowerCase().includes(q));
  }, [images, filterText]);

  return (
    <div className="h-full min-h-0 overflow-y-auto bg-slate-950 p-6 text-white">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleUpload}
      />
      <div className="max-w-6xl mx-auto">

        <h1 className="text-3xl font-bold mb-8
          bg-gradient-to-r from-cyan-400 to-purple-400
          bg-clip-text text-transparent">
          PIXEL Image Studio
        </h1>

        <div className="bg-slate-900 border border-cyan-500/20
          rounded-xl p-6 mb-8">

          <textarea
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            placeholder="Describe the image you want to create..."
            maxLength={2000}
            disabled={isGenerating}
            className="w-full h-32 bg-slate-950 border
              border-slate-700 rounded-lg p-4
              text-white resize-none"
          />

          <div className="mt-4 flex items-stretch gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              title="Upload an image to your gallery"
              className="rounded-lg px-4 py-3
                bg-sky-600 hover:bg-sky-500
                font-semibold flex items-center justify-center gap-2
                disabled:opacity-50"
            >
              {uploading ? (
                <span className="inline-block h-4 w-4 rounded-full
                  border-2 border-white border-t-transparent animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              {uploading ? 'Uploading…' : 'Upload'}
            </button>

            <button
              type="button"
              onClick={handleGenerate}
              disabled={isGenerating || !prompt.trim()}
              className="flex-1 rounded-lg py-3
                bg-gradient-to-r from-cyan-500 to-purple-600
                font-semibold disabled:opacity-50"
            >
              {isGenerating ? 'Generating image...' : 'Generate Image'}
            </button>
          </div>

          {error && (
            <div className="mt-4 p-3 rounded-lg
              bg-red-900/30 border border-red-500/30
              text-red-300">
              {error}
            </div>
          )}
        </div>

        <section>
          <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
            <h2 className="text-xl font-semibold">
              Image Gallery
              {images.length > 0 && (
                <span className="ml-2 text-sm font-normal text-slate-400">
                  {filteredImages.length} / {images.length}
                </span>
              )}
            </h2>

            {images.length > 0 && (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={filterText}
                  onChange={e => setFilterText(e.target.value)}
                  placeholder="Filter by prompt…"
                  className="bg-slate-950 border border-slate-700 rounded-lg
                    px-3 py-2 text-sm text-white placeholder-slate-500
                    w-48 focus:border-cyan-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleClearAll}
                  disabled={isClearingAll}
                  className="rounded-lg px-3 py-2 text-sm
                    bg-red-950/50 border border-red-500/30
                    text-red-300 hover:bg-red-900/50
                    disabled:opacity-50 flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {isClearingAll ? 'Clearing…' : 'Clear All'}
                </button>
              </div>
            )}
          </div>

          {isHistoryLoading && (
            <div className="flex items-center gap-3 p-6
              bg-slate-900 border border-slate-700 rounded-xl
              text-slate-300">
              <div className="h-8 w-8 rounded-full border-2
                border-cyan-400 border-t-transparent animate-spin" />
              <span>
                Loading your saved images...
              </span>
            </div>
          )}

          {!isHistoryLoading && historyError && (
            <div className="p-4 rounded-xl bg-slate-900
              border border-red-500/30">
              <p className="text-red-300 mb-3">
                Couldn't load your saved images: {historyError}
              </p>
              <button
                type="button"
                onClick={() => loadHistory()}
                className="rounded-lg px-4 py-2
                  bg-red-900/40 border border-red-500/40
                  text-red-200 hover:bg-red-900/60"
              >
                Retry
              </button>
            </div>
          )}

          {!isHistoryLoading && !historyError && images.length === 0 && (
            <div className="p-8 rounded-xl bg-slate-900
              border border-dashed border-slate-700
              text-center text-slate-400">
              <p className="mb-2">
                No images in your gallery yet.
              </p>
              <p className="text-sm">
                Describe an idea above and generate your first image —
                it will be saved here for next time.
              </p>
            </div>
          )}

          {!isHistoryLoading && !historyError && images.length > 0 && filteredImages.length === 0 && (
            <div className="p-6 rounded-xl bg-slate-900
              border border-dashed border-slate-700
              text-center text-slate-400">
              <p>No images match &ldquo;{filterText}&rdquo;</p>
              <button
                type="button"
                onClick={() => setFilterText('')}
                className="mt-2 text-sm text-cyan-400 hover:text-cyan-300"
              >
                Clear filter
              </button>
            </div>
          )}

          {!isHistoryLoading && filteredImages.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2
              xl:grid-cols-3 gap-5">

              {filteredImages.map(image => {
                const isDeleting = deletingIds.has(image.id);
                const isCopied = copiedId === image.id;

                return (
                  <div
                    key={image.id}
                    className="bg-slate-900 border border-slate-700
                      rounded-xl overflow-hidden"
                  >
                    {failedImageIds[image.id] ? (
                      <div className="w-full aspect-square flex
                        items-center justify-center bg-slate-950
                        border-b border-slate-700 p-4 text-center">
                        <p className="text-sm text-slate-500">
                          This image could not be loaded.
                        </p>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setLightboxImage(image)}
                        className="block w-full cursor-zoom-in"
                        title="Click to enlarge"
                        aria-label={`View image: ${image.prompt}`}
                      >
                        <img
                          src={image.imageUrl}
                          alt={image.prompt}
                          className="w-full aspect-square object-cover"
                          onError={() =>
                            setFailedImageIds(prev => ({
                              ...prev,
                              [image.id]: true
                            }))
                          }
                        />
                      </button>
                    )}

                    <div className="p-4">
                      <p className="text-sm text-slate-300 mb-3 line-clamp-2">
                        {image.prompt}
                      </p>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleDownload(image)}
                          className="flex-1 rounded-lg py-2
                            bg-cyan-600 hover:bg-cyan-500
                            text-sm font-medium"
                        >
                          Download
                        </button>

                        <button
                          type="button"
                          onClick={() => handleCopyUrl(image)}
                          disabled={isDeleting}
                          className="rounded-lg p-2
                            bg-slate-800 hover:bg-slate-700
                            text-slate-300 hover:text-white
                            disabled:opacity-40"
                          title="Copy image URL"
                          aria-label="Copy image URL"
                        >
                          {isCopied ? (
                            <Check className="w-4 h-4 text-cyan-400" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDelete(image)}
                          disabled={isDeleting}
                          className="rounded-lg p-2
                            bg-slate-800 hover:bg-red-900/60
                            text-slate-400 hover:text-red-300
                            disabled:opacity-40"
                          title="Delete image"
                          aria-label="Delete image"
                        >
                          {isDeleting ? (
                            <div className="w-4 h-4 rounded-full
                              border-2 border-slate-400
                              border-t-transparent animate-spin" />
                          ) : (
                            <Trash2 className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

            </div>
          )}
        </section>
      </div>

      {/* Lightbox modal — renders as a fixed overlay above all content */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4"
          onClick={() => setLightboxImage(null)}
          role="dialog"
          aria-modal="true"
          aria-label={`Image preview: ${lightboxImage.prompt}`}
        >
          <div
            className="bg-slate-900 border border-slate-700 rounded-xl
              max-w-3xl w-full overflow-hidden max-h-[90vh] flex flex-col"
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <p className="text-sm text-slate-300 truncate flex-1 mr-3">
                {lightboxImage.prompt}
              </p>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white shrink-0"
                aria-label="Close preview"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Image body */}
            <div className="flex-1 overflow-y-auto p-4 flex items-center justify-center bg-slate-950">
              <img
                src={lightboxImage.imageUrl}
                alt={lightboxImage.prompt}
                className="max-w-full max-h-[60vh] object-contain"
              />
            </div>

            {/* Footer actions */}
            <div className="flex items-center gap-2 px-4 py-3 border-t border-slate-700 flex-wrap">
              <button
                type="button"
                onClick={() => handleDownload(lightboxImage)}
                className="rounded-lg px-4 py-2 bg-cyan-600
                  hover:bg-cyan-500 text-sm font-medium"
              >
                Download
              </button>

              <button
                type="button"
                onClick={() => handleCopyUrl(lightboxImage)}
                className="rounded-lg px-4 py-2 bg-slate-800
                  hover:bg-slate-700 text-sm flex items-center gap-2"
              >
                {copiedId === lightboxImage.id ? (
                  <>
                    <Check className="w-4 h-4 text-cyan-400" /> Copied!
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" /> Copy URL
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleDelete(lightboxImage)}
                disabled={deletingIds.has(lightboxImage.id)}
                className="rounded-lg px-4 py-2 bg-red-950/60
                  border border-red-500/30 text-red-300
                  hover:bg-red-900/60 text-sm flex items-center gap-2
                  disabled:opacity-50 ml-auto"
              >
                {deletingIds.has(lightboxImage.id) ? (
                  <div className="w-4 h-4 rounded-full border-2
                    border-red-400 border-t-transparent animate-spin" />
                ) : (
                  <Trash2 className="w-4 h-4" />
                )}
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}