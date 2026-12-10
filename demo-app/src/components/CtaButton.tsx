import React from 'react';

interface CtaButtonProps {
  label: string;
  onClick?: () => void;
}

export const CtaButton: React.FC<CtaButtonProps> = ({ label, onClick }) => {
  return (
    // INTENTIONAL BUG #2 FOR TESTING UI BRIDGE:
    // Poor contrast ratio: White text (#ffffff) on light gray background (#f1f5f9)
    <button
      id="hero-cta-button"
      className="btn-cta-primary"
      data-ui-source="src/components/CtaButton.tsx:12"
      data-ui-component="CtaButton"
      onClick={onClick}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '12px 28px',
        fontSize: '15px',
        fontWeight: 600,
        borderRadius: '10px',
        backgroundColor: '#4f46e5',
        color: '#ffffff',
        border: '1px solid #4338ca',
        boxShadow: '0 4px 12px rgba(79, 70, 229, 0.3)',
        cursor: 'pointer',
        transition: 'all 0.2s ease',
      }}
    >
      {label}
      <svg
        style={{ marginLeft: '8px', width: '16px', height: '16px' }}
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
      >
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
      </svg>
    </button>
  );
};
