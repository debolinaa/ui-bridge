import React from 'react';
import { Header } from './components/Header';
import { CtaButton } from './components/CtaButton';
import { StatsGrid } from './components/StatsGrid';
import { PricingCard } from './components/PricingCard';
import { DoctorCard } from './components/DoctorCard';

export const App: React.FC = () => {
  return (
    <div style={{ minHeight: '100vh', paddingBottom: '80px' }}>
      <Header />

      <main className="container">
        {/* Banner with instructions */}
        <div style={{
          background: 'rgba(99, 102, 241, 0.08)',
          border: '1px solid rgba(99, 102, 241, 0.25)',
          borderRadius: '12px',
          padding: '16px 20px',
          marginBottom: '40px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span style={{ fontSize: '20px' }}>🌉</span>
            <div>
              <div style={{ fontSize: '14px', fontWeight: 700, color: '#e0e7ff' }}>
                UI Bridge Demo Testbed Active
              </div>
              <div style={{ fontSize: '13px', color: '#a5b4fc' }}>
                This React app has intentional UI/styling defects. Activate the UI Bridge Chrome Extension to inspect and diagnose them.
              </div>
            </div>
          </div>
          <div style={{
            fontSize: '12px',
            color: '#c7d2fe',
            background: 'rgba(255, 255, 255, 0.06)',
            padding: '6px 12px',
            borderRadius: '8px',
          }}>
            Vite Dev Port: 5173
          </div>
        </div>

        {/* Hero Section */}
        <section style={{ textAlign: 'center', padding: '40px 0 60px' }}>
          <div style={{
            display: 'inline-block',
            fontSize: '12px',
            fontWeight: 700,
            textTransform: 'uppercase',
            letterSpacing: '0.08em',
            padding: '6px 14px',
            borderRadius: '999px',
            background: 'rgba(168, 85, 247, 0.15)',
            color: '#c084fc',
            border: '1px solid rgba(168, 85, 247, 0.3)',
            marginBottom: '20px',
          }}>
            Next-Gen Edge Intelligence
          </div>

          <h1 style={{
            fontSize: '52px',
            fontWeight: 800,
            lineHeight: 1.15,
            letterSpacing: '-0.03em',
            maxWidth: '800px',
            margin: '0 auto 20px',
            background: 'linear-gradient(180deg, #ffffff 0%, #cbd5e1 100%)',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
          }}>
            Real-Time Observability for Modern Cloud Architectures
          </h1>

          <p style={{
            fontSize: '18px',
            color: '#94a3b8',
            maxWidth: '620px',
            margin: '0 auto 36px',
            lineHeight: 1.6,
          }}>
            Monitor distributed microservices, inspect sub-millisecond traces, and diagnose anomalies with native telemetry.
          </p>

          {/* CTA Button containing intentional Bug #2 */}
          <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '16px' }}>
            <CtaButton label="Deploy Cluster Now" onClick={() => alert('Clicked CTA')} />
            <button
              style={{
                padding: '12px 24px',
                fontSize: '15px',
                fontWeight: 600,
                color: '#cbd5e1',
                borderRadius: '10px',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                background: 'rgba(255, 255, 255, 0.03)',
              }}
            >
              Read Specification
            </button>
          </div>
          <p style={{ fontSize: '12px', color: '#64748b', marginTop: '10px' }}>
            (Bug 1 above: Notice the &quot;Deploy Cluster Now&quot; button has low text contrast: #ffffff on #f1f5f9)
          </p>
        </section>

        {/* Stats Grid Section */}
        <section style={{ marginBottom: '60px' }}>
          <h2 className="section-title">Telemetry Snapshot</h2>
          <p className="section-subtitle">Real-time throughput metrics across global ingestion clusters</p>
          <StatsGrid />
        </section>

        {/* Pricing Tier Section */}
        <section id="pricing" style={{ marginBottom: '60px' }}>
          <h2 className="section-title">Infrastructure Plans</h2>
          <p className="section-subtitle">Predictable, transparent cloud pricing with automated autoscaling</p>

          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: '24px',
          }}>
            <PricingCard
              name="Developer"
              price="$29"
              period="mo"
              description="Ideal for single developers & prototypes"
              features={[
                'Up to 5 global edge regions',
                '1,000,000 trace events/mo',
                'Community support forum',
                '7-day metric retention',
              ]}
            />
            <PricingCard
              name="Pro Enterprise"
              price="$149"
              period="mo"
              description="For production services requiring 99.99% SLA"
              features={[
                'Unlimited global edge regions',
                '25,000,000 trace events/mo',
                'Dedicated engineer support (24/7)',
                '1-year telemetry retention',
                'Custom SSO & RBAC',
              ]}
              isPopular={true}
              highlightBug={true}
            />
            <PricingCard
              name="Dedicated Edge"
              price="$499"
              period="mo"
              description="Isolated bare-metal instances with custom compliance"
              features={[
                'Custom hardware acceleration',
                'Unlimited events & throughput',
                'Dedicated enterprise Slack channel',
                'HIPAA & SOC-2 compliance',
              ]}
            />
          </div>
          <p style={{ fontSize: '12px', color: '#64748b', marginTop: '16px', textAlign: 'center' }}>
            (Bug 2 above: Notice the &quot;Select Tier&quot; button on the Pro Enterprise card has excessive top spacing, sitting noticeably lower than the other cards)
          </p>
        </section>

        {/* Clinical Support & Doctor Cards Section */}
        <section id="doctors" style={{ marginBottom: '60px' }}>
          <h2 className="section-title">On-Demand Telehealth Specialists</h2>
          <p className="section-subtitle">Connect with on-call platform reliability medical doctors & specialists</p>

          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
            gap: '24px',
          }}>
            <DoctorCard
              name="Dr. Sarah Mitchell, MD"
              specialty="Digital Health & Telemetry Specialist"
              rating={4.9}
              reviewsCount={128}
              availableTime="Available Today (10:30 AM)"
            />
            <DoctorCard
              name="Dr. Alex Rivera, PhD"
              specialty="Cognitive Systems & Diagnostics"
              rating={4.8}
              reviewsCount={94}
              availableTime="Available Tomorrow (2:00 PM)"
            />
          </div>
        </section>
      </main>
    </div>
  );
};

export default App;
