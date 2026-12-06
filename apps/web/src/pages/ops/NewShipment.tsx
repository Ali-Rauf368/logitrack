import { useNavigate } from "react-router";
import { BookingForm } from "@/components/booking";
import { PageHeader } from "@/components/ui";

export default function NewShipment() {
  const navigate = useNavigate();
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="New shipment" subtitle="Book on behalf of a customer. The price comes from the company tariff and the customer's discount." />
      <BookingForm onBooked={(s) => navigate(`/shipments/${s._id}`)} />
    </div>
  );
}
