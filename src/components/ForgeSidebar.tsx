import React, { useCallback, useEffect, useState } from 'react';
import { forgeFetch } from './forgeApi';
import './ForgeSidebar.css';

/** A file chosen in the FORGE workspace, passed on to the file viewer. */
export interface ForgeFile {
  name: string;
  path: string;
}

interface ForgeEntry {
  name: string;
  type: 'file' | 'directory';
  path: string;
}

interface ForgeSidebarProps {
  selectedFile: ForgeFile | null;
  onSelectFile: (file: ForgeFile) => void;
}

const parseEntry = (raw: unknown): ForgeEntry | null => {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.name !== 'string' || typeof entry.path !== 'string' || typeof entry.type !== 'string') {
    return null;
  }
  return {
    name: entry.name,
    path: entry.path,
    type: entry.type === 'directory' ? 'directory' : 'file'
  };
};

const extractError = async (res: Response): Promise<string> => {
  const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
  return data.message || data.error || `Request failed (HTTP ${res.status})`;
};

const ForgeSidebar: React.FC<ForgeSidebarProps> = ({ selectedFile, onSelectFile }) => {
  const [projects, setProjects] = useState<ForgeEntry[]>([]);
  const [projectsState, setProjectsState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [projectsError, setProjectsError] = useState<string | null>(null);

  const [openProject, setOpenProject] = useState<string | null>(null);
  const [openFiles, setOpenFiles] = useState<ForgeEntry[]>([]);
  const [openLoading, setOpenLoading] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  const loadProjects = useCallback(async () => {
    setProjectsState('loading');
    setProjectsError(null);
    try {
      const res = await forgeFetch('/api/forge/projects');
      if (!res.ok) throw new Error(await extractError(res));
      const body = (await res.json()) as { data?: unknown[] };
      const entries = (Array.isArray(body.data) ? body.data : [])
        .map(parseEntry)
        .filter((e): e is ForgeEntry => e !== null);
      setProjects(entries);
      setProjectsState('ready');
    } catch (err) {
      setProjectsError(err instanceof Error ? err.message : 'Unable to load FORGE projects');
      setProjectsState('error');
    }
  }, []);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const toggleProject = useCallback(
    async (name: string) => {
      if (openProject === name) {
        setOpenProject(null);
        setOpenFiles([]);
        setOpenError(null);
        return;
      }
      setOpenProject(name);
      setOpenLoading(true);
      setOpenError(null);
      setOpenFiles([]);
      try {
        const res = await forgeFetch(`/api/forge/project/${encodeURIComponent(name)}/files`);
        if (!res.ok) throw new Error(await extractError(res));
        const body = (await res.json()) as { data?: unknown[] };
        const entries = (Array.isArray(body.data) ? body.data : [])
          .map(parseEntry)
          .filter((e): e is ForgeEntry => e !== null);
        setOpenFiles(entries);
      } catch (err) {
        setOpenError(err instanceof Error ? err.message : 'Unable to load project files');
      } finally {
        setOpenLoading(false);
      }
    },
    [openProject]
  );

  return (
    <div className="forge-sidebar">
      <div className="sidebar-header">
        <h3>FORGE Development Studio</h3>
        <div className="sidebar-controls">
          <button
            className="refresh-btn"
            onClick={loadProjects}
            disabled={projectsState === 'loading'}
          >
            ↻ Refresh
          </button>
        </div>
      </div>

      <div className="project-list">
        <h4>Projects</h4>

        {projectsState === 'loading' && <div className="loading">Loading projects…</div>}

        {projectsState === 'error' && (
          <div className="error">
            <p>{projectsError || 'Could not load FORGE projects.'}</p>
            <p>The FORGE workspace is unreachable — its API is disabled until authentication is configured.</p>
            <button className="refresh-btn" onClick={loadProjects}>
              Retry
            </button>
          </div>
        )}

        {projectsState === 'ready' &&
          (projects.length === 0 ? (
            <div className="no-projects">No projects in the FORGE workspace.</div>
          ) : (
            <div>
              {projects.map((entry) => {
                const isOpen = entry.type === 'directory' && openProject === entry.name;
                return (
                  <div className="file-tree-item" key={entry.path}>
                    {entry.type === 'directory' ? (
                      <button
                        className={`folder-item ${isOpen ? 'expanded' : ''}`}
                        onClick={() => toggleProject(entry.name)}
                        title={`Open ${entry.name}`}
                      >
                        <span className="folder-icon">{isOpen ? '📂' : '📁'}</span>
                        <span className="folder-name">{entry.name}</span>
                      </button>
                    ) : (
                      <button
                        className={`file-item ${selectedFile?.path === entry.path ? 'selected' : ''}`}
                        onClick={() => onSelectFile({ name: entry.name, path: entry.path })}
                        title={entry.path}
                      >
                        <span className="file-icon">📄</span>
                        <span className="file-name">{entry.name}</span>
                      </button>
                    )}

                    {isOpen && (
                      <div className="file-tree-children">
                        {openLoading && <div className="loading">Loading files…</div>}
                        {openError && (
                          <div className="error">
                            <p>{openError}</p>
                          </div>
                        )}
                        {!openLoading && !openError && openFiles.length === 0 && (
                          <div className="no-projects">No files in this project.</div>
                        )}
                        {!openLoading &&
                          !openError &&
                          openFiles.map((child) => (
                            <button
                              key={child.path}
                              className={`file-item ${selectedFile?.path === child.path ? 'selected' : ''}`}
                              onClick={() => onSelectFile({ name: child.name, path: child.path })}
                              title={child.path}
                            >
                              <span className="file-icon">📄</span>
                              <span className="file-name">{child.name}</span>
                            </button>
                          ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
      </div>
    </div>
  );
};

export default ForgeSidebar;