import { Prompt } from "@better-giving/ui";
import { useLocation, useNavigate, useOutletContext } from "react-router";
import type { IReg } from "@/reg";
import { awaiting_signature } from "@/reg/schema";

const SuccessPrompt = () => {
  const navigate = useNavigate();
  const { search } = useLocation();
  const reg = useOutletContext<IReg>();
  // closing lands on the review page, whose Back returns to the list's view
  return (
    <Prompt
      type="success"
      onClose={() =>
        navigate(
          { pathname: "..", search },
          { preventScrollReset: true, replace: true }
        )
      }
    >
      {awaiting_signature(reg) ? "Agreement sent" : "Review submitted"}
    </Prompt>
  );
};
export default SuccessPrompt;
