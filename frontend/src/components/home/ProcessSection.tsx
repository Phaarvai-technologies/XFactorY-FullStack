const STEPS = [
  {
    num: "01",
    title: "Guided walkthrough",
    desc: "A factory team member films the shop floor with a phone, following guided prompts in their own language.",
  },
  {
    num: "02",
    title: "Computer vision",
    desc: "The footage is read to identify machines and nameplates, and each machine is matched to what it can do.",
  },
  {
    num: "03",
    title: "Human verification",
    desc: "Our team checks the record against the footage and with the factory before anything goes live.",
  },
  {
    num: "04",
    title: "Privacy layer",
    desc: "Only verified capability and availability are published, as the factory agrees. No production data or designs.",
  },
  {
    num: "05",
    title: "Matched",
    desc: "A new requirement is matched to verified capability and availability, including nearby units in the cluster.",
  },
] as const;

export function ProcessSection() {
  return (
    <section className="process" id="how-it-works">
      <div className="wrap">
        <div className="section-head">
          <h2>Verified on the ground, not self-declared</h2>
          <p className="desc">
            A capability appears on XfactorY only after it has been through every step.
            That is the difference between XfactorY and a listing site.
          </p>
        </div>

        <div className="process-row">
          {STEPS.flatMap((step, index) => {
            const card = (
              <div key={step.num} className="process-card">
                <div className="process-num">{step.num}</div>
                <div className="process-title">{step.title}</div>
                <div className="process-desc">{step.desc}</div>
              </div>
            );

            if (index === STEPS.length - 1) {
              return [card];
            }

            return [
              card,
              <div key={`arrow-${step.num}`} className="process-arrow" aria-hidden="true">
                →
              </div>,
            ];
          })}
        </div>
      </div>
    </section>
  );
}
