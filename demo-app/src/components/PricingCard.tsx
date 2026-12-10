import React from 'react';

interface PricingTier {
  name: string;
  price: string;
  period: string;
  description: string;
  features: string[];
  isPopular?: boolean;
  highlightBug?: boolean;
}

export const PricingCard: React.FC<PricingTier> = ({
  name,
  price,
  period,
  description,
  features,
  isPopular,
  highlightBug,
}) => {
  return (
    <div
      className="glass-card pricing-card"
      style={{
        padding: '32px',
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        border: isPopular ? '1px solid rgba(99, 102, 241, 0.6)' : '1px solid rgba(255, 255, 255, 0.08)',
        background: isPopular
          ? 'linear-gradient(180deg, rgba(99, 102, 241, 0.12) 0%, rgba(18, 24, 38, 0.7) 100%)'
          : undefined,
      }}
    >
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
          <div>
            <h3 style={{ fontSize: '20px', fontWeight: 700, color: '#f8fafc' }}>{name}</h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', marginTop: '4px' }}>{description}</p>
          </div>

          {isPopular && (
            <span
              id="popular-badge"
              className="badge-popular"
              style={{
                fontSize: '11px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                background: '#6366f1',
                color: '#ffffff',
                padding: '4px 10px',
                borderRadius: '999px',
              }}
            >
              Most Popular
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', gap: '4px', margin: '24px 0' }}>
          <span style={{ fontSize: '38px', fontWeight: 800, color: '#f8fafc', letterSpacing: '-0.03em' }}>{price}</span>
          <span style={{ fontSize: '14px', color: '#94a3b8' }}>/{period}</span>
        </div>

        <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '32px' }}>
          {features.map((feature, idx) => (
            <li key={idx} style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '14px', color: '#cbd5e1' }}>
              <svg style={{ width: '16px', height: '16px', color: '#10b981', flexShrink: 0 }} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
              </svg>
              <span>{feature}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* INTENTIONAL BUG #2 FOR TESTING UI BRIDGE: */}
      {/* Layout defect: Excessive top spacing on Select Tier button */}
      {/* Misaligned relative to the other pricing cards */}

      <button
        id={highlightBug ? 'pricing-select-btn' : undefined}
        className="btn-pricing-tier"
        data-ui-source="src/components/PricingCard.tsx:85"
        data-ui-component="PricingCard"
        style={{
          width: '100%',
          padding: '12px',
          borderRadius: '10px',
          fontWeight: 600,
          fontSize: '14px',
          background: isPopular ? '#6366f1' : 'rgba(255, 255, 255, 0.05)',
          color: '#ffffff',
          border: isPopular ? 'none' : '1px solid rgba(255, 255, 255, 0.1)',
          transition: 'background 0.2s',
          marginTop: highlightBug ? '56px' : '0px',
        }}
      >
        Select Tier
      </button>
    </div>
  );
};
