import React from 'react';
import './ForgeFileViewer.css';

const ForgeFileViewer: React.FC = () => {
  return (
    <div className="forge-file-viewer">
      <div className="viewer-header">
        <h3>File Viewer</h3>
        <div className="viewer-controls">
          <span className="file-name">No file selected</span>
        </div>
      </div>
      
      <div className="no-content">
        Select a file from the project explorer to view its contents
      </div>
    </div>
  );
};

export default ForgeFileViewer;