-- Extend the existing service-only receipt contract with bounded parity actions.
alter table public.crm_telegram_command_receipts
  drop constraint crm_telegram_command_receipts_action_check;
alter table public.crm_telegram_command_receipts
  add constraint crm_telegram_command_receipts_action_check check (action in (
    'creator.status','creator.toggle','creator.dial','media.price','media.caption','bundle.price',
    'campaign.winback','business.name','business.bio','business.username','payout.record','payout.void',
    'media.upload','bundle.add','business.photo','business.story','business.remove_photo','bundle.create','bundle.rename'
  ));
