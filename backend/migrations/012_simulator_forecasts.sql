-- Independent teaching scenario. Never feeds dispatch, payments or live metering.
CREATE TABLE ml_simulator_hours (
 organization_id uuid NOT NULL REFERENCES organizations(id), scenario_version text NOT NULL,
 interval_end timestamptz NOT NULL, available_at timestamptz,
 quality text NOT NULL CHECK(quality IN ('complete','partial','missing')),
 power_kw double precision CHECK(power_kw>=0 AND power_kw<'Infinity'::float8),
 confirmed_idle boolean NOT NULL, observed_seconds integer NOT NULL CHECK(observed_seconds BETWEEN 0 AND 3600),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,scenario_version,interval_end),
 CHECK(mod(extract(epoch FROM interval_end)::numeric,3600)=0),
 CHECK((quality='complete')=(power_kw IS NOT NULL)),
 CHECK((quality='complete')=(available_at IS NOT NULL)),
 CHECK(available_at IS NULL OR available_at>=interval_end),
 CHECK(quality<>'complete' OR observed_seconds=3600),
 CHECK(NOT confirmed_idle OR (quality='complete' AND power_kw=0))
);
CREATE TABLE simulator_forecast_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id),
 origin timestamptz NOT NULL, generated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 model_version text NOT NULL, scenario_version text NOT NULL,
 input_hash text NOT NULL CHECK(input_hash ~ '^[a-f0-9]{64}$'),
 model_hash text NOT NULL CHECK(model_hash ~ '^[a-f0-9]{64}$'), result jsonb NOT NULL,
 CHECK(mod(extract(epoch FROM origin)::numeric,3600)=0),
 CHECK(result->>'source'='simulator' AND result->>'mode'='dynamic_inference'),
 CHECK(jsonb_array_length(result->'points')=24)
);
CREATE INDEX simulator_forecast_latest ON simulator_forecast_runs(organization_id,generated_at DESC,id DESC);
CREATE TRIGGER immutable_ml_simulator_hour BEFORE UPDATE OR DELETE ON ml_simulator_hours FOR EACH ROW EXECUTE FUNCTION immutable_session_result();
CREATE TRIGGER immutable_simulator_forecast BEFORE UPDATE OR DELETE ON simulator_forecast_runs FOR EACH ROW EXECUTE FUNCTION immutable_session_result();
