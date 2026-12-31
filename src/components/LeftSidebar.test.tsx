import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import LeftSidebar from './LeftSidebar';

describe('LeftSidebar', () => {
  const props = {
    currentAgent: 'NEXUS',
    onAgentChange: () => {},
    onRunPipeline: () => {},
  };

  beforeEach(() => {
    localStorage.clear();
    cleanup();
  });

  it('renders the agent list with a collapse control', () => {
    render(<LeftSidebar {...props} />);
    expect(screen.getByText('NEXUS')).toBeInTheDocument();
    expect(screen.getByText('FORGE')).toBeInTheDocument();
    expect(screen.getByLabelText('Collapse sidebar')).toBeInTheDocument();
  });

  it('shows the 1–5 keyboard shortcut hint next to each agent', () => {
    render(<LeftSidebar {...props} />);
    for (const hint of ['1', '2', '3', '4', '5']) {
      expect(screen.getAllByText(hint).length).toBeGreaterThan(0);
    }
  });

  it('collapses to a rail and persists the choice to localStorage', () => {
    render(<LeftSidebar {...props} />);
    fireEvent.click(screen.getByLabelText('Collapse sidebar'));

    expect(screen.getByLabelText('Expand sidebar')).toBeInTheDocument();
    expect(localStorage.getItem('nexus-left-collapsed')).toBe('true');
  });

  it('starts collapsed when the preference was saved', () => {
    localStorage.setItem('nexus-left-collapsed', 'true');
    render(<LeftSidebar {...props} />);
    expect(screen.getByLabelText('Expand sidebar')).toBeInTheDocument();
  });

  it('expands again and clears the saved preference', () => {
    localStorage.setItem('nexus-left-collapsed', 'true');
    render(<LeftSidebar {...props} />);
    fireEvent.click(screen.getByLabelText('Expand sidebar'));

    expect(screen.getByLabelText('Collapse sidebar')).toBeInTheDocument();
    expect(localStorage.getItem('nexus-left-collapsed')).toBe('false');
  });
});