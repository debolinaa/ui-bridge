import React from 'react';

export const StatsGrid: React.FC = () => {
  const stats = [
    { label: 'Total API Requests', value: '42.8M', change: '+18.2%', isPositive: true },
    { label: 'Active Edge Nodes', value: '1,280', change: '+4.5%', isPositive: true },
    // INTENTIONAL BUG #4 FOR TESTING UI BRIDGE:
    // This stat card has broken padding and misaligned baseline alignment
    { label: 'Mean Latency (p99)', value: '14.2ms', change: '-2.1%', isPositive: true, hasPaddingGlitch: true },
    { label: 'System Availability', value: '99.98%', change: '+0.01%', isPositive: true },
  ];

  return (
    <div style={{
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
      gap: '20px',
      marginBottom: '48px',
    }}>
      {stats.map((stat, idx) => (
        <div
          key={idx}
          className="glass-card"
          id={`stat-card-${idx}`}
          style={{
            // Bug 4: 3rd card has 60px padding top/bottom and 4px left/right
            padding: stat.hasPaddingGlitch ? '60px 4px 10px 4px' : '24px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ fontSize: '13px', fontWeight: 500, color: '#94a3b8', marginBottom: '8px' }}>
            {stat.label}
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
            <span style={{ fontSize: '28px', fontWeight: 800, color: '#f8fafc', letterSpacing: '-0.02em' }}>
              {stat.value}
            </span>
            <span style={{
              fontSize: '12px',
              fontWeight: 600,
              color: stat.isPositive ? '#10b981' : '#ef4444',
              background: stat.isPositive ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)',
              padding: '2px 8px',
              borderRadius: '6px',
            }}>
              {stat.change}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
};
