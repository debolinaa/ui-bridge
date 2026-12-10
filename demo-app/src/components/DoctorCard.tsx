import React, { useState } from 'react';

interface DoctorCardProps {
  name: string;
  specialty: string;
  rating: number;
  reviewsCount: number;
  availableTime: string;
  avatarUrl?: string;
}

export const DoctorCard: React.FC<DoctorCardProps> = ({
  name,
  specialty,
  rating,
  reviewsCount,
  availableTime,
}) => {
  const [booked, setBooked] = useState(false);

  return (
    <div
      className="glass-card doctor-card"
      id="doctor-card-primary"
      style={{
        padding: '24px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        gap: '16px',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        borderRadius: '14px',
      }}
    >
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '14px' }}>
          <div
            style={{
              width: '48px',
              height: '48px',
              borderRadius: '12px',
              background: 'linear-gradient(135deg, #3b82f6 0%, #2dd4bf 100%)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 700,
              fontSize: '18px',
              color: '#ffffff',
            }}
          >
            🩺
          </div>
          <div>
            <h3 style={{ fontSize: '17px', fontWeight: 700, color: '#f8fafc' }}>{name}</h3>
            <p style={{ fontSize: '13px', color: '#94a3b8' }}>{specialty}</p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: '#cbd5e1', marginBottom: '16px' }}>
          <span style={{ color: '#f59e0b', fontWeight: 700 }}>★ {rating}</span>
          <span style={{ color: '#64748b' }}>({reviewsCount} verified reviews)</span>
          <span style={{ marginLeft: 'auto', color: '#10b981', fontWeight: 600 }}>● {availableTime}</span>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderTop: '1px solid rgba(255, 255, 255, 0.06)', paddingTop: '16px' }}>
        <div>
          <span style={{ fontSize: '11px', color: '#64748b', textTransform: 'uppercase' }}>Consultation</span>
          <div style={{ fontSize: '16px', fontWeight: 700, color: '#f8fafc' }}>$85 / session</div>
        </div>

        {/* Target button for user prompt testing around line 47 */}
        <button
          id="btn-book-appointment"
          className="btn-book-appointment"
          data-ui-source="src/components/DoctorCard.tsx:47"
          data-ui-component="DoctorCard"
          onClick={() => setBooked(!booked)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '12px 24px',
            fontSize: '14px',
            fontWeight: 600,
            borderRadius: '10px',
            backgroundColor: booked ? '#10b981' : '#6366f1',
            color: '#ffffff',
            border: 'none',
            boxShadow: '0 4px 14px rgba(99, 102, 241, 0.4)',
            cursor: 'pointer',
            transition: 'all 0.2s ease',
            width: '184px',
            height: '48px',
          }}
        >
          {booked ? '✓ Appointment Set' : 'Book Appointment'}
        </button>
      </div>
    </div>
  );
};
