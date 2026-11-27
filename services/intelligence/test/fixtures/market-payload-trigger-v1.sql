CREATE OR REPLACE FUNCTION sync_paper_trading_payload() RETURNS trigger AS $$
BEGIN
  NEW.market_revision := CASE WHEN TG_OP='UPDATE' THEN OLD.market_revision+1 ELSE 0 END;
  IF NEW.id='market-v1' THEN
    IF TG_OP='INSERT' THEN
      NEW.broker_payload := NEW.payload->'brokerPaper';
    ELSIF NEW.payload->'brokerPaper' IS DISTINCT FROM OLD.payload->'brokerPaper' THEN
      NEW.broker_payload := NEW.payload->'brokerPaper';
    ELSE
      NEW.broker_payload := COALESCE(NEW.broker_payload,NEW.payload->'brokerPaper');
    END IF;
    NEW.broker_context := jsonb_build_object(
      'id',NEW.payload->'id','status',NEW.payload->'status','config',NEW.payload->'config',
      'instruments',NEW.payload->'instruments','benchmarks',NEW.payload->'benchmarks',
      'hybridExperiment',CASE WHEN TG_OP='UPDATE' AND OLD.broker_context IS NOT NULL
        AND NEW.payload->'hybridExperiment' IS NOT DISTINCT FROM OLD.payload->'hybridExperiment'
        THEN OLD.broker_context->'hybridExperiment' ELSE NEW.payload->'hybridExperiment' END);
    NEW.broker_revision := CASE WHEN TG_OP='UPDATE' THEN OLD.broker_revision+1 ELSE 0 END;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
