import React from 'react';
import './ForgeSidebar.css';

const ForgeSidebar: React.FC = () => {
  // This is a mock component for demonstration purposes
  return (
    <div className="forge-sidebar">
      <div className="sidebar-header">
        <h3>FORGE Development Studio</h3>
        <div className="sidebar-controls">
          <button className="refresh-btn" onClick={() => window.location.reload()}>
            ↻ Refresh
          </button>
        </div>
      </div>
      
      <div className="project-list">
        <h4>Projects</h4>
        <div className="no-projects">No projects found</div>
      </div>
    </div>
  );
};

export default ForgeSidebar;