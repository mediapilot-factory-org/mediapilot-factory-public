-- S10BIS-019: compare internal silence bounds with the audio, not the JSON element.
-- Serialize validation with concurrent writers; the migration runner owns the transaction.
LOCK TABLE audio_quality_assessments IN SHARE ROW EXCLUSIVE MODE;

CREATE OR REPLACE FUNCTION audio_quality_measurements_valid(value jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN jsonb_typeof(value) <> 'object' THEN false
    ELSE
      value ?& ARRAY[
        'durationMs', 'sampleFrames', 'samplePeakDbfs', 'truePeakDbtp',
        'integratedLoudnessLufs', 'loudnessRangeLu',
        'silenceThresholdDbfs', 'silenceWindowMs', 'leadingSilenceMs',
        'trailingSilenceMs', 'internalSilences', 'totalSilenceMs',
        'silenceRatio', 'fullScaleSampleCount', 'clippedSampleCount',
        'entirelySilent'
      ]
      AND (SELECT count(*) FROM jsonb_object_keys(value)) = 16
      AND jsonb_typeof(value -> 'durationMs') = 'number'
      AND (value ->> 'durationMs')::numeric BETWEEN 1 AND 9007199254740991
      AND (value ->> 'durationMs')::numeric =
        trunc((value ->> 'durationMs')::numeric)
      AND jsonb_typeof(value -> 'sampleFrames') = 'number'
      AND (value ->> 'sampleFrames')::numeric BETWEEN 1 AND 9007199254740991
      AND (value ->> 'sampleFrames')::numeric =
        trunc((value ->> 'sampleFrames')::numeric)
      AND jsonb_typeof(value -> 'silenceThresholdDbfs') = 'number'
      AND (value ->> 'silenceThresholdDbfs')::numeric BETWEEN -120 AND 0
      AND jsonb_typeof(value -> 'silenceWindowMs') = 'number'
      AND (value ->> 'silenceWindowMs')::numeric BETWEEN 1 AND 9007199254740991
      AND (value ->> 'silenceWindowMs')::numeric =
        trunc((value ->> 'silenceWindowMs')::numeric)
      AND jsonb_typeof(value -> 'leadingSilenceMs') = 'number'
      AND jsonb_typeof(value -> 'trailingSilenceMs') = 'number'
      AND jsonb_typeof(value -> 'totalSilenceMs') = 'number'
      AND (value ->> 'leadingSilenceMs')::numeric BETWEEN 0
        AND (value ->> 'durationMs')::numeric
      AND (value ->> 'trailingSilenceMs')::numeric BETWEEN 0
        AND (value ->> 'durationMs')::numeric
      AND (value ->> 'totalSilenceMs')::numeric BETWEEN 0
        AND (value ->> 'durationMs')::numeric
      AND (value ->> 'leadingSilenceMs')::numeric =
        trunc((value ->> 'leadingSilenceMs')::numeric)
      AND (value ->> 'trailingSilenceMs')::numeric =
        trunc((value ->> 'trailingSilenceMs')::numeric)
      AND (value ->> 'totalSilenceMs')::numeric =
        trunc((value ->> 'totalSilenceMs')::numeric)
      AND (value ->> 'totalSilenceMs')::numeric >=
        (value ->> 'leadingSilenceMs')::numeric
      AND (value ->> 'totalSilenceMs')::numeric >=
        (value ->> 'trailingSilenceMs')::numeric
      AND jsonb_typeof(value -> 'silenceRatio') = 'number'
      AND (value ->> 'silenceRatio')::numeric BETWEEN 0 AND 1
      AND abs(
        (value ->> 'silenceRatio')::numeric -
        (value ->> 'totalSilenceMs')::numeric /
          (value ->> 'durationMs')::numeric
      ) <= 0.000000000001
      AND jsonb_typeof(value -> 'fullScaleSampleCount') = 'number'
      AND jsonb_typeof(value -> 'clippedSampleCount') = 'number'
      AND (value ->> 'fullScaleSampleCount')::numeric BETWEEN 0
        AND 9007199254740991
      AND (value ->> 'clippedSampleCount')::numeric BETWEEN 0
        AND (value ->> 'fullScaleSampleCount')::numeric
      AND (value ->> 'fullScaleSampleCount')::numeric =
        trunc((value ->> 'fullScaleSampleCount')::numeric)
      AND (value ->> 'clippedSampleCount')::numeric =
        trunc((value ->> 'clippedSampleCount')::numeric)
      AND jsonb_typeof(value -> 'entirelySilent') = 'boolean'
      AND jsonb_typeof(value -> 'internalSilences') = 'array'
      AND jsonb_array_length(value -> 'internalSilences') <= 16
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(value -> 'internalSilences') AS item
        WHERE jsonb_typeof(item) <> 'object'
          OR NOT item ?& ARRAY['startMs', 'endMs', 'durationMs']
          OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 3
          OR jsonb_typeof(item -> 'startMs') <> 'number'
          OR jsonb_typeof(item -> 'endMs') <> 'number'
          OR jsonb_typeof(item -> 'durationMs') <> 'number'
          OR (item ->> 'startMs')::numeric < 0
          OR (item ->> 'endMs')::numeric <=
            (item ->> 'startMs')::numeric
          OR (item ->> 'endMs')::numeric >
            (audio_quality_measurements_valid.value ->> 'durationMs')::numeric
          OR (item ->> 'durationMs')::numeric <>
            (item ->> 'endMs')::numeric -
            (item ->> 'startMs')::numeric
          OR (item ->> 'startMs')::numeric <>
            trunc((item ->> 'startMs')::numeric)
          OR (item ->> 'endMs')::numeric <>
            trunc((item ->> 'endMs')::numeric)
          OR (item ->> 'durationMs')::numeric <>
            trunc((item ->> 'durationMs')::numeric)
      )
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(value -> 'internalSilences')
          WITH ORDINALITY AS current_item(item, position)
        INNER JOIN jsonb_array_elements(value -> 'internalSilences')
          WITH ORDINALITY AS previous_item(item, position)
          ON previous_item.position + 1 = current_item.position
        WHERE (current_item.item ->> 'startMs')::numeric <
          (previous_item.item ->> 'endMs')::numeric
      )
      AND (
        (value ->> 'entirelySilent')::boolean = false
        OR (
          (value ->> 'totalSilenceMs')::numeric =
            (value ->> 'durationMs')::numeric
          AND (value ->> 'leadingSilenceMs')::numeric =
            (value ->> 'durationMs')::numeric
          AND (value ->> 'trailingSilenceMs')::numeric =
            (value ->> 'durationMs')::numeric
          AND (value ->> 'fullScaleSampleCount')::numeric = 0
          AND (value ->> 'clippedSampleCount')::numeric = 0
          AND jsonb_array_length(value -> 'internalSilences') = 0
        )
      )
      AND (
        (value ->> 'entirelySilent')::boolean = true
        OR (
          jsonb_typeof(value -> 'samplePeakDbfs') = 'number'
          AND (value ->> 'samplePeakDbfs')::numeric BETWEEN -120 AND 1
          AND jsonb_typeof(value -> 'truePeakDbtp') = 'number'
          AND (value ->> 'truePeakDbtp')::numeric BETWEEN -120 AND 12
          AND jsonb_typeof(value -> 'integratedLoudnessLufs') = 'number'
          AND (value ->> 'integratedLoudnessLufs')::numeric BETWEEN -120 AND 12
          AND jsonb_typeof(value -> 'loudnessRangeLu') = 'number'
          AND (value ->> 'loudnessRangeLu')::numeric BETWEEN 0 AND 100
        )
      )
      AND (
        (value ->> 'entirelySilent')::boolean = false
        OR (
          value -> 'samplePeakDbfs' = 'null'::jsonb
          AND value -> 'truePeakDbtp' = 'null'::jsonb
          AND value -> 'integratedLoudnessLufs' = 'null'::jsonb
          AND value -> 'loudnessRangeLu' = 'null'::jsonb
        )
      )
  END;
$$;

-- Function replacement must not leave retained rows violating the CHECK contract.
DO $guard$
BEGIN
  IF EXISTS (
    SELECT 1 FROM audio_quality_assessments
    WHERE NOT coalesce(
      audio_quality_measurements_valid(input_measurements)
      AND audio_quality_measurements_valid(output_measurements),
      false
    )
  ) THEN
    RAISE EXCEPTION 'AUDIO_QUALITY_MEASUREMENTS_UPGRADE_UNSAFE: retained evidence violates the target validator'
      USING ERRCODE = '23514';
  END IF;
END;
$guard$;
