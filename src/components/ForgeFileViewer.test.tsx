import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import ForgeFileViewer from './ForgeFileViewer';
import { forgeFetch } from './forgeApi';

// Replace the FORGE API client so the viewer never touches the network in tests.
vi.mock('./forgeApi', () => ({ forgeFetch: vi.fn() }));

describe('ForgeFileViewer', () => {
  beforeEach(() => {
    vi.mocked(forgeFetch).mockReset();
  });

  it('shows a prompt when no file is selected', () => {
    render(<ForgeFileViewer selectedFile={null} />);

    expect(screen.getAllByText(/No file selected/i).length).toBeGreaterThan(0);
    expect(vi.mocked(forgeFetch)).not.toHaveBeenCalled();
  });

  it('shows a loading indicator while a file request is in flight', () => {
    vi.mocked(forgeFetch).mockReturnValue(new Promise<Response>(() => {}));

    render(<ForgeFileViewer selectedFile={{ name: 'app.ts', path: 'src/app.ts' }} />);

    expect(screen.getByText(/Loading file/i)).toBeTruthy();
    expect(vi.mocked(forgeFetch)).toHaveBeenCalledTimes(1);
  });
});