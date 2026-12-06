import { useNavigate } from "react-router";
import { BookingForm } from "@/components/booking";
import { PageHeader } from "@/components/ui";
import { PortalLayout } from "./PortalLayout";

export default function PortalBook() {
  const nav = useNavigate();
  return (
    <PortalLayout>
      <PageHeader title="Book a shipment" subtitle="You'll see the price before you confirm. Bookings are reviewed by our dispatch team." />
      <BookingForm onBooked={(s) => nav(`/portal/shipments/${s._id}`)} />
    </PortalLayout>
  );
}
