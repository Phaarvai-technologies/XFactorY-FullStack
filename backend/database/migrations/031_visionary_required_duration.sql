-- Visionary request form "Required duration": kept on the project (like the other manufacturing
-- needs) so it survives choosing a manufacturer, a refresh or another device, and each project
-- keeps its own. Until now it was only saved in the per-manufacturer draft (Save button), which
-- cannot exist before a manufacturer is chosen. Additive and idempotent; existing rows stay NULL.
ALTER TABLE visionary_projects
    ADD COLUMN IF NOT EXISTS required_duration TEXT;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_visionary_projects_required_duration') THEN
        ALTER TABLE visionary_projects ADD CONSTRAINT chk_visionary_projects_required_duration
            CHECK (required_duration IS NULL OR required_duration IN
                   ('1_week', '2_weeks', '1_month', '2_months', '3_months', '6_months'));
    END IF;
END $$;
