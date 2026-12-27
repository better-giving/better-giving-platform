import { EIN, LEGAL_NAME } from "@better-giving/brand";
import { flat_colors } from "@better-giving/brand/flat";
import type { PropsWithChildren, ReactNode } from "react";
import { Body, Container, Head, Html, Section, Text } from "react-email";
import { APP_NAME } from "../constants";
import { Hr } from "./hr";
import { SocialLinks } from "./social-links";

export type PublicLayoutProps = PropsWithChildren<{
  type?: "registration" | "donation" | "fund";
  /** why the reader got this, centered under the links */
  reason?: ReactNode;
  /** false for a notice whose only ask is in its body */
  social_links?: boolean;
  bottom_content?: ReactNode;
}>;

export function PublicLayout({
  children,
  type,
  reason,
  social_links = true,
  bottom_content,
}: PublicLayoutProps) {
  return (
    <Html lang="en">
      <Head>
        <title>{`Email from ${APP_NAME}`}</title>
      </Head>
      <Body
        style={{
          fontFamily: "sans-serif",
          // the app's page ground: --background is this same gray-1 step.
          backgroundColor: flat_colors.gray_1,
          // explicit ink: clients that force dark mode invert inherited text
          // while still honouring an explicit background — white on white.
          color: flat_colors.gray_12,
        }}
      >
        <Container style={{ padding: 16 }}>
          <Section>
            {children}
            {type !== "donation" && (
              <>
                <Text style={{ margin: 0 }}>
                  {type === "fund" ? "Best" : "Warm"} regards,
                </Text>
                <Text
                  style={{
                    margin: 0,
                    fontWeight: 600,
                    color: flat_colors.primary,
                  }}
                >
                  The {APP_NAME} Team
                </Text>
              </>
            )}
          </Section>
          <Hr />
          {social_links && <SocialLinks />}

          {type === "registration" && (
            <Text style={{ textAlign: "center", margin: 0, marginTop: 4 }}>
              You received this email because you have registered your
              organization with us.
            </Text>
          )}

          {reason && (
            <Text
              style={{
                textAlign: "center",
                margin: 0,
                marginTop: social_links ? 4 : 10,
              }}
            >
              {reason}
            </Text>
          )}

          <Text
            style={{
              textAlign: "center",
              margin: 0,
              marginTop: 4,
              fontSize: 13,
              color: flat_colors.gray_11,
            }}
          >
            {LEGAL_NAME} is a 501(c)(3) nonprofit{" "}
            <span style={{ whiteSpace: "nowrap" }}>(EIN {EIN}).</span>
            <br />© {new Date().getUTCFullYear()} {LEGAL_NAME} All rights
            reserved.
          </Text>
          {bottom_content}
        </Container>
      </Body>
    </Html>
  );
}
