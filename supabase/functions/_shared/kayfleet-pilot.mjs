// Temporary Fast Rent LIVE pilot: only the operator's verified Ride24 account
// may proceed beyond supplier quote into the paid booking workflow.
// No client-supplied ID, email, query parameter or API header can grant access.
export const KAYFLEET_PARTNER_ID="776e8e67-0d41-4349-801c-f48fecfdc1d5";
export const KAYFLEET_TEST_USER_ID="53332e03-2db5-4895-b75d-48c17339824f";

export function isKayfleetPilot(partner){
  return !!partner && partner.id===KAYFLEET_PARTNER_ID
    &&partner.api_provider==="kayfleet"
    &&partner.api_enabled===true
    &&partner.api_status==="pilot"
    &&partner.api_settings?.pilot_enabled===true
    &&partner.api_settings?.pilot_user_id===KAYFLEET_TEST_USER_ID;
}

export function kayfleetBookingAllowed(partner,userId){
  if(!partner || partner.id!==KAYFLEET_PARTNER_ID) return true;
  if(isKayfleetPilot(partner)) return userId===KAYFLEET_TEST_USER_ID;
  // Production acceptance is separate from the pilot. Never allow the
  // public to book just because an administrator flipped api_enabled.
  return partner.api_provider==="kayfleet"
    &&partner.api_enabled===true
    &&partner.api_status==="active"
    &&partner.api_settings?.kayfleet_certified===true;
}
