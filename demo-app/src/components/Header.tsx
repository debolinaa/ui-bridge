import React from 'react';
import { UserDropdown } from './UserDropdown';

export const Header: React.FC = () => {
  return (
    <header style={{
      borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
      padding: '16px 0',
      marginBottom: '40px',
      background: 'rgba(11, 15, 25, 0.8)',
      backdropFilter: 'blur(10px)',
      position: 'sticky',
      top: 0,
      zIndex: 40,
    }}>
      <div className="container" style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}>
        {/* Brand */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{
            width: '36px',
            height: '36px',
            borderRadius: '10px',
            background: 'linear-gradient(135deg, #6366f1 0%, #a855f7 100%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: 800,
            fontSize: '18px',
            color: '#ffffff',
            boxShadow: '0 0 15px rgba(99, 102, 241, 0.5)',
          }}>
            A
          </div>
          <div>
            <span style={{ fontSize: '18px', fontWeight: 700, letterSpacing: '-0.02em', color: '#ffffff' }}>
              Apex<span style={{ color: '#818cf8' }}>Metrics</span>
            </span>
            <span style={{
              marginLeft: '8px',
              fontSize: '11px',
              fontWeight: 600,
              padding: '2px 8px',
              borderRadius: '999px',
              background: 'rgba(99, 102, 241, 0.15)',
              color: '#a5b4fc',
              border: '1px solid rgba(99, 102, 241, 0.3)',
            }}>
              v2.4
            </span>
          </div>
        </div>

        {/* Navigation */}
        <nav style={{ display: 'flex', alignItems: 'center', gap: '28px' }}>
          <a href="#overview" style={{ fontSize: '14px', fontWeight: 500, color: '#f8fafc' }}>Overview</a>
          <a href="#pricing" style={{ fontSize: '14px', fontWeight: 500, color: '#94a3b8' }}>Pricing</a>
          <a href="#analytics" style={{ fontSize: '14px', fontWeight: 500, color: '#94a3b8' }}>Analytics</a>
          <a href="#docs" style={{ fontSize: '14px', fontWeight: 500, color: '#94a3b8' }}>Docs</a>
        </nav>

        {/* Profile with Dropdown */}
        <UserDropdown />
      </div>
    </header>
  );
};
