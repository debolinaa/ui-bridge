import React, { useState } from 'react';

export const UserDropdown: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div
      id="user-dropdown-container"
      className="dropdown-wrapper"
      data-ui-source="src/components/UserDropdown.tsx:7"
      data-ui-component="UserDropdown"
      style={{
        position: 'relative',
      }}
    >
      <button
        id="profile-toggle-button"
        data-ui-source="src/components/UserDropdown.tsx:16"
        data-ui-component="UserDropdown"
        onClick={() => setIsOpen(!isOpen)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          padding: '6px 12px',
          borderRadius: '10px',
          border: '1px solid rgba(255, 255, 255, 0.1)',
          background: 'rgba(255, 255, 255, 0.04)',
          color: '#f8fafc',
          fontSize: '13px',
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        <div style={{
          width: '28px',
          height: '28px',
          borderRadius: '50%',
          background: '#818cf8',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: '12px',
          fontWeight: 700,
          color: '#0f172a',
        }}>
          JD
        </div>
        <span>John Doe</span>
        <svg style={{ width: '14px', height: '14px', color: '#94a3b8' }} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {/* INTENTIONAL BUG #3 FOR TESTING UI BRIDGE: */}
      {/* Misaligned dropdown position: shifted vertically (top: 80px) and horizontally (right: -60px) */}
      {isOpen && (
        <div
          id="profile-menu"
          data-ui-source="src/components/UserDropdown.tsx:56"
          data-ui-component="UserDropdown"
          style={{
            position: 'absolute',
            top: '80px',
            right: '-60px',
            width: '180px',
            background: '#1e293b',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            borderRadius: '10px',
            boxShadow: '0 10px 25px rgba(0, 0, 0, 0.5)',
            padding: '8px 0',
            zIndex: 100,
          }}
        >
          <a href="#profile" style={{ display: 'block', padding: '8px 16px', fontSize: '13px', color: '#cbd5e1' }}>
            Your Profile
          </a>
          <a href="#settings" style={{ display: 'block', padding: '8px 16px', fontSize: '13px', color: '#cbd5e1' }}>
            Project Settings
          </a>
          <div style={{ height: '1px', background: 'rgba(255, 255, 255, 0.08)', margin: '4px 0' }} />
          <a href="#logout" style={{ display: 'block', padding: '8px 16px', fontSize: '13px', color: '#f87171' }}>
            Sign Out
          </a>
        </div>
      )}
    </div>
  );
};
