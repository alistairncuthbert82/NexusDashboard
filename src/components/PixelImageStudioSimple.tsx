import { useCallback, useEffect, useState } from 'react';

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

  return (
    <div className="min-h-screen bg-slate-950 p-6 text-white">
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

          <button
            type="button"
            onClick={handleGenerate}
            disabled={isGenerating || !prompt.trim()}
            className="mt-4 w-full rounded-lg py-3
              bg-gradient-to-r from-cyan-500 to-purple-600
              font-semibold disabled:opacity-50"
          >
            {isGenerating ? 'Generating image...' : 'Generate Image'}
          </button>

          {error && (
            <div className="mt-4 p-3 rounded-lg
              bg-red-900/30 border border-red-500/30
              text-red-300">
              {error}
            </div>
          )}
        </div>

        <section>
          <h2 className="text-xl font-semibold mb-4">
            Image Gallery
          </h2>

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

          {!isHistoryLoading && images.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2
              xl:grid-cols-3 gap-5">

              {images.map(image => (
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
                    <a
                      href={image.imageUrl}
                      target="_blank"
                      rel="noopener noreferrer"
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
                    </a>
                  )}

                  <div className="p-4">
                    <p className="text-sm text-slate-300 mb-3">
                      {image.prompt}
                    </p>

                    <button
                      type="button"
                      onClick={() => handleDownload(image)}
                      className="w-full rounded-lg py-2
                        bg-cyan-600 hover:bg-cyan-500"
                    >
                      Download Image
                    </button>
                  </div>
                </div>
              ))}

            </div>
          )}
        </section>
      </div>
    </div>
  );
}