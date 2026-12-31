import React, { useEffect, useRef, useState } from 'react';
import type { ForgeFile } from './ForgeSidebar';
import { forgeFetch } from './forgeApi';

// highlight.js: core + a small set of languages for real syntax highlighting.
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import json from 'highlight.js/lib/languages/json';
import css from 'highlight.js/lib/languages/css';
import xml from 'highlight.js/lib/languages/xml';
import csharp from 'highlight.js/lib/languages/csharp';
import bash from 'highlight.js/lib/languages/bash';
import python from 'highlight.js/lib/languages/python';
import go from 'highlight.js/lib/languages/go';
import yaml from 'highlight.js/lib/languages/yaml';
import 'highlight.js/styles/atom-one-dark.css';
import './ForgeFileViewer.css';

// Register only the languages we render (keeps the bundle far smaller than hljs.full).
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('css', css);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('csharp', csharp);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('python', python);
hljs.registerLanguage('go', go);
hljs.registerLanguage('yaml', yaml);

interface ForgeFileViewerProps {
  selectedFile: ForgeFile | null;
}

const ForgeFileViewer: React.FC<ForgeFileViewerProps> = ({ selectedFile }) => {
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const codeRef = useRef<HTMLPreElement | null>(null);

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

  // Re-highlight the code block whenever its content changes (and on first render).
  useEffect(() => {
    if (codeRef.current) {
      hljs.highlightElement(codeRef.current);
    }
  }, [content]);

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
          <pre className="file-content" ref={codeRef}>{content ?? ''}</pre>
        </div>
      )}
    </div>
  );
};

export default ForgeFileViewer;