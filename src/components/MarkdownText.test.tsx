import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import MarkdownText from './MarkdownText';

describe('MarkdownText code blocks', () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    cleanup();
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
  });

  it('renders a fenced code block with a language label and copy button', () => {
    render(<MarkdownText text={'Here is code:\n\n```js\nconst a = 1;\n```'} />);
    expect(screen.getByText('const a = 1;')).toBeInTheDocument();
    expect(screen.getByText('js')).toBeInTheDocument();
    expect(screen.getByLabelText('Copy code')).toBeInTheDocument();
  });

  it('copies the block code to the clipboard', () => {
    render(<MarkdownText text={'```js\nconst a = 1;\n```'} />);
    fireEvent.click(screen.getByLabelText('Copy code'));
    expect(writeText).toHaveBeenCalledWith('const a = 1;');
  });

  it('confirms the copy with a "Copied" state', async () => {
    render(<MarkdownText text={'```js\nconst a = 1;\n```'} />);
    fireEvent.click(screen.getByLabelText('Copy code'));
    await waitFor(() => expect(screen.getByLabelText('Copied')).toBeInTheDocument());
  });
});