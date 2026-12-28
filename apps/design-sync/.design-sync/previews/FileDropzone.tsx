import { FileDropzone } from "@better-giving/ui";

const image = ["image/png", "image/jpeg", "image/webp"];
const document = ["application/pdf", "image/png", "image/jpeg"];

const on_select = () => {};

const banner = {
  label: "Banner",
  accept: image,
  max_size: 4e6,
  aspect: 4,
  facts: { dimensions: "Best at 1584 × 396 px" },
  labels: { add: "Add banner" },
  on_select,
};

const id = {
  label: "Government issued ID",
  hint: "Passport, driver's license, or ID card.",
  required: true,
  accept: document,
  max_size: 4e6,
  facts: true,
  on_select,
};

export const EmptyDocument = () => <FileDropzone {...id} />;

export const EmptyPicture = () => <FileDropzone {...banner} />;

export const EmptyLogo = () => (
  <FileDropzone
    {...banner}
    label="Logo"
    aspect={1}
    facts={{ dimensions: "Best at 315 × 315 px" }}
    labels={{ add: "Add logo" }}
  />
);

export const HeldDocument = () => (
  <FileDropzone
    {...id}
    file={{
      name: "passport.pdf",
      href: "https://better.giving/api/docs?ref=passport.pdf",
    }}
    on_remove={() => {}}
  />
);

export const Uploading = () => (
  <FileDropzone
    {...id}
    upload={{ name: "passport.pdf", size: 1.8e6 }}
    on_cancel={() => {}}
  />
);

export const TooLarge = () => (
  <FileDropzone
    {...banner}
    error="harbor-van.jpg is 8.4 MB, over the 4 MB limit."
  />
);

export const FailedUpload = () => (
  <FileDropzone {...id} error="The upload failed." on_retry={() => {}} />
);

export const Disabled = () => <FileDropzone {...banner} disabled />;
