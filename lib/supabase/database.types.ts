export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      domains: {
        Row: {
          id: string;
          user_id: string;
          domain: string;
          domain_key: string;
          data: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          domain: string;
          data: Json;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: never;
          user_id?: never;
          domain?: string;
          data?: Json;
          created_at?: never;
          updated_at?: string;
        };
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      replace_my_domains: {
        Args: { p_domains: Json; p_expect_empty?: boolean };
        Returns: undefined;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
