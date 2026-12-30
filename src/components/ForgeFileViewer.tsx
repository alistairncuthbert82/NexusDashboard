import React, { useEffect, useState } from 'react';
import type { ForgeFile } from './ForgeSidebar';
import { forgeFetch } from './forgeApi';
import './ForgeFileViewer.css';

interface ForgeFileViewerProps {
  selectedFile: ForgeFile | null;
}

const ForgeFileViewer: React.FC<ForgeFileViewerProps> = ({ selectedFile }) => {
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedFile) {
      setContent(null);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setContent(null);

    (async () => {
      try {
        const res = await forgeFetch(
          `/api/forge/file?filePath=${encodeURIComponent(selectedFile.path)}`,
          { signal: controller.signal }
        );
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
          throw new Error(data.message || data.error || `Request failed (HTTP ${res.status})`);
        }
        const body = (await res.json()) as { data?: { content?: unknown } };
        if (typeof body?.data?.content !== 'string') {
          throw new Error('Unexpected file response');
        }
        if (!cancelled) setContent(body.data.content);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to read file');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selectedFile]);

  return (
    <div className="forge-file-viewer">
      <div className="viewer-header">
        <h3>File Viewer</h3>
        <div className="viewer-controls">
          <span className="file-name">{selectedFile ? selectedFile.name : 'No file selected'}</span>
        </div>
      </div>

      {!selectedFile && (
        <div className="no-content">
          No file selected. Choose a file from the workspace on the left to view its contents.
        </div>
      )}

      {selectedFile && loading && <div className="loading">Loading file…</div>}

      {selectedFile && !loading && error && <div className="error">{error}</div>}

      {selectedFile && !loading && !error && (
        <div className="file-content-container">
          <pre className="file-content">{content ?? ''}</pre>
        </div>
      )}
    </div>
  );
};

export default ForgeFileViewer;